//! 全局全文搜索。
//!
//! **为什么是内存扫描而不是索引库**：实测语料 393 篇 / 6.6 MB。
//! tantivy 要付出重依赖 + 索引落盘 + 一致性维护的代价；SQLite FTS5 对中文
//! 只有 trigram 分词器可用，而它要求查询词 ≥3 字符 —— 「部署」「登录」这类
//! 两字词直接搜不到，对中文文档是硬伤。
//!
//! 并行读盘 + 子串匹配对这个量级绰绰有余，而且中文任意长度都能搜、
//! 无分词、无索引、无一致性问题。语料涨到百 MB 级再换实现即可，
//! 上层只依赖本模块的 `search()` 签名。

use rayon::prelude::*;
use serde::{Deserialize, Serialize};

use crate::config::Config;
use crate::index::Index;

/// 单条命中。片段拆成三段返回，前端直接拼渲染 ——
/// 避免在 Rust 的字节索引和 JS 的 UTF-16 索引之间做易错的换算。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub project_id: String,
    pub project_name: String,
    pub rel: String,
    pub title: String,
    pub score: i32,
    /// 命中在正文中的第几行（1 起）。0 表示命中的是标题或路径。
    pub line: usize,
    pub before: String,
    pub matched: String,
    pub after: String,
}

/// 片段上下文长度（字符数，不是字节）。
const CTX_BEFORE: usize = 28;
const CTX_AFTER: usize = 72;
/// 超过这个大小的文件不做正文搜索，只搜标题 —— 避免一个几 MB 的日志拖慢整体。
const MAX_BODY_BYTES: u64 = 2 * 1024 * 1024;

/// 从字节位置 `pos` 向两侧按**字符**截取上下文。
/// 直接切字节会在中文中间截断导致 panic，所以必须走 char 边界。
pub(crate) fn split_around(text: &str, pos: usize, len: usize) -> (String, String, String) {
    let head = &text[..pos];
    let start = head
        .char_indices()
        .rev()
        .nth(CTX_BEFORE)
        .map(|(i, _)| i)
        .unwrap_or(0);

    let tail_from = pos + len;
    let tail = &text[tail_from..];
    let end = tail
        .char_indices()
        .nth(CTX_AFTER)
        .map(|(i, _)| tail_from + i)
        .unwrap_or(text.len());

    // 片段里的换行会让结果列表高度乱跳，压成空格
    let flat = |s: &str| s.replace(['\n', '\r'], " ").trim().to_string();
    (
        flat(&text[start..pos]),
        text[pos..tail_from].to_string(),
        flat(&text[tail_from..end]),
    )
}

/// 命中位置在第几行（1 起）。
/// 把小写文本里的命中区间换算回原文的字节区间。
/// 匹配只能在小写文本上做，但片段要给原文（搜 `deploy` 命中 `Deploy` 时该显示 `Deploy`），
/// 而小写化会改变个别字符的字节长度（`İ` 2 → 3 字节，开尔文符号 3 → 1 字节），两边的位置不能混用。
/// 只在命中后走一遍，不为每篇文档预建位置表。
pub(crate) fn orig_span(text: &str, lower_pos: usize, lower_len: usize) -> (usize, usize) {
    let mut acc = 0usize;
    let mut start = None;
    for (i, ch) in text.char_indices() {
        if start.is_none() && acc >= lower_pos {
            start = Some(i);
        }
        if acc >= lower_pos + lower_len {
            return (start.unwrap_or(i), i);
        }
        acc += ch.to_lowercase().map(char::len_utf8).sum::<usize>();
    }
    (start.unwrap_or(text.len()), text.len())
}

fn line_of(text: &str, pos: usize) -> usize {
    text[..pos].matches('\n').count() + 1
}

struct Candidate {
    project_id: String,
    project_name: String,
    root: std::path::PathBuf,
    rel: String,
    title: String,
    size: u64,
}

/// 搜索范围。两个字段都为 None = 搜全部工程；
/// `project_id` 优先于 `space_id`（选了具体工程就不必再看它属于哪个空间）。
#[derive(Debug, Default, Clone, Copy)]
pub struct Scope<'a> {
    pub project_id: Option<&'a str>,
    pub space_id: Option<&'a str>,
}

impl<'a> Scope<'a> {
    pub(crate) fn accepts(&self, p: &crate::config::Project) -> bool {
        if let Some(id) = self.project_id {
            return p.id == id;
        }
        if let Some(sid) = self.space_id {
            return p.space_id == sid;
        }
        true
    }
}

/// 搜索匹配的字段，三者可多选。默认全选；前端不允许全部关掉，
/// 但即便全关也只会让 score 恒为 0、返回空集，不会出错。
#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fields {
    pub title: bool,
    pub body: bool,
    pub filename: bool,
}

impl Fields {
    pub fn all() -> Self {
        Self {
            title: true,
            body: true,
            filename: true,
        }
    }
}

/// 搜索。范围由 `scope` 决定，见 `Scope`；匹配字段由 `fields` 决定，见 `Fields`。
pub fn search(
    cfg: &Config,
    index: &Index,
    query: &str,
    scope: Scope,
    fields: Fields,
    limit: usize,
) -> Vec<SearchHit> {
    let ql = query.trim().to_lowercase();
    if ql.is_empty() {
        return Vec::new();
    }

    // 1) 收集候选文件。扫描结果走缓存，第一次搜索会把所有项目扫一遍。
    let mut candidates: Vec<Candidate> = Vec::new();
    for p in &cfg.projects {
        if !scope.accepts(p) {
            continue;
        }
        if !p.path.is_dir() {
            continue;
        }
        let scan = index.get_or_scan(
            &p.id,
            &p.path,
            &p.name,
            &cfg.effective_excludes(&p.id),
            cfg.settings.use_gitignore,
            false,
        );
        for d in &scan.flat {
            candidates.push(Candidate {
                project_id: p.id.clone(),
                project_name: p.name.clone(),
                root: p.path.clone(),
                rel: d.rel.clone(),
                title: d.title.clone(),
                size: d.size,
            });
        }
    }

    // 2) 并行读盘 + 匹配。IO 密集，rayon 能把几百个文件的读取压到几十毫秒。
    //    body 未选时不读盘，纯标题/文件名搜索因此快很多。
    let mut hits: Vec<SearchHit> = candidates
        .par_iter()
        .filter_map(|c| match_one(c, &ql, fields))
        .collect();

    // 3) 排序：分数降序，同分按标题稳定排序，避免每次搜索结果乱跳
    hits.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.title.cmp(&b.title)));
    hits.truncate(limit);
    hits
}

fn match_one(c: &Candidate, ql: &str, fields: Fields) -> Option<SearchHit> {
    let mut score = 0i32;

    if fields.title {
        let title_l = c.title.to_lowercase();
        if title_l == *ql {
            score += 400; // 标题完全相同
        } else if title_l.contains(ql) {
            score += 200;
        }
    }
    if fields.filename {
        let rel_l = c.rel.to_lowercase();
        if rel_l.contains(ql) {
            score += 60;
        }
    }

    // 正文匹配：仅当选了 body 才读盘，否则跳过 —— 纯标题/文件名搜索不掉一次 IO
    let body = if fields.body && c.size <= MAX_BODY_BYTES {
        std::fs::read_to_string(c.root.join(&c.rel)).ok()
    } else {
        None
    };

    let mut line = 0usize;
    let (before, matched, after) = match &body {
        Some(text) => {
            let lower = text.to_lowercase();
            match lower.find(ql) {
                Some(pos) => {
                    // 出现次数计分，但设上限：一篇提了 100 次不代表比标题命中更相关
                    let count = lower.matches(ql).count().min(20) as i32;
                    score += 10 + count * 3;
                    // `pos` 是 lower 里的字节位置，直接拿去切原文可能落在字符中间而 panic，
                    // 先换算回原文的区间
                    let (start, end) = orig_span(text, pos, ql.len());
                    line = line_of(text, start);
                    split_around(text, start, end - start)
                }
                None => (String::new(), String::new(), String::new()),
            }
        }
        None => (String::new(), String::new(), String::new()),
    };

    if score == 0 {
        return None;
    }

    // 标题/路径命中但正文没有（或正文未参与搜索）：片段退化成正文首行作预览；
    // body 没读时 first_line(None) 返回空串，结果行只剩标题与路径，仍可定位
    let (before, matched, after) = if matched.is_empty() {
        (String::new(), String::new(), first_line(body.as_deref()))
    } else {
        (before, matched, after)
    };

    Some(SearchHit {
        project_id: c.project_id.clone(),
        project_name: c.project_name.clone(),
        rel: c.rel.clone(),
        title: c.title.clone(),
        score,
        line,
        before,
        matched,
        after,
    })
}

/// 取正文首个非空、非标题、非 front matter 的行，作为预览。
fn first_line(body: Option<&str>) -> String {
    let Some(text) = body else {
        return String::new();
    };
    let mut in_fm = false;
    for (i, raw) in text.lines().take(60).enumerate() {
        let t = raw.trim();
        if i == 0 && t == "---" {
            in_fm = true;
            continue;
        }
        if in_fm {
            if t == "---" {
                in_fm = false;
            }
            continue;
        }
        if t.is_empty() || t.starts_with('#') || t.starts_with("```") {
            continue;
        }
        return t.chars().take(CTX_AFTER + CTX_BEFORE).collect();
    }
    String::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_around_respects_char_boundaries() {
        let text = "前面的中文内容需要保留边界，命中词在这里，后面还有一些中文";
        let pos = text.find("命中词").unwrap();
        let (b, m, a) = split_around(text, pos, "命中词".len());
        assert_eq!(m, "命中词");
        assert!(b.ends_with("，"));
        assert!(a.starts_with("在这里"));
    }

    #[test]
    fn line_of_counts_from_one() {
        let t = "a\nb\nc";
        assert_eq!(line_of(t, 0), 1);
        assert_eq!(line_of(t, 2), 2);
        assert_eq!(line_of(t, 4), 3);
    }

    /// 命中之前有小写化后变长的字符（土耳其语的 `İ`）时，命中位置对不上原文的字符边界。
    /// 以前拿它去切原文数行号，会直接 panic。
    #[test]
    fn body_match_survives_length_changing_lowercase() {
        let root = std::env::temp_dir().join(format!("readout-search-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("a.md"), "İstanbul\n部署说明").unwrap();
        let c = Candidate {
            project_id: "p".into(),
            project_name: "P".into(),
            root: root.clone(),
            rel: "a.md".into(),
            title: "a".into(),
            size: 0,
        };
        let hit = match_one(&c, "部署", Fields::all()).unwrap();
        assert_eq!((hit.line, hit.matched.as_str()), (2, "部署"));
        // 片段给的是原文而不是小写化后的文本
        std::fs::write(root.join("a.md"), "İ Deploy The App").unwrap();
        let hit = match_one(&c, "deploy", Fields::all()).unwrap();
        assert_eq!(
            (
                hit.before.as_str(),
                hit.matched.as_str(),
                hit.after.as_str()
            ),
            ("İ", "Deploy", "The App")
        );
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn first_line_skips_frontmatter_and_headings() {
        let t = "---\ntitle: x\n---\n\n# 标题\n\n真正的第一段\n";
        assert_eq!(first_line(Some(t)), "真正的第一段");
    }
}
