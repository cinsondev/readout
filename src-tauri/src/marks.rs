//! 高亮批注与已读状态的写入口。
//!
//! 数据本身只是 `UiState` 上两张按文档记的表（`marks_by_doc` / `read_by_doc`），这里负责命令层不该管的校验：
//! 工程必须在配置里（临时查看的根不落盘，否则重启后 id 失效的记录会堆在配置里）、
//! 高亮文本不能为空（空锚点永远重建不出来，存了也是垃圾）、颜色与状态只认已知值。

use serde::Serialize;

use crate::bail;
use crate::config::{Config, Mark, MARK_KEEP};
use crate::error::Result;
use crate::index::Index;

/// 可用的高亮色名。前端 CSS 按同名的 `::highlight(readout-marks-<color>)` 画。
pub const COLORS: &[&str] = &["amber", "green", "blue", "pink"];

/// 高亮文本上限（字符数）。选中整篇文档也「高亮」一下的话，配置文件会跟着文档一起长。
pub const MAX_TEXT: usize = 2000;

fn ensure_project(cfg: &Config, project_id: &str) -> Result<()> {
    if cfg.project(project_id).is_none() {
        bail!("Project not found, so the highlight can’t be saved" | "工程不存在，无法记录高亮");
    }
    Ok(())
}

fn ensure_color(color: &str) -> Result<()> {
    if !COLORS.contains(&color) {
        bail!("Unknown highlight color: {color}" | "未知的高亮颜色：{color}");
    }
    Ok(())
}

pub fn add(cfg: &mut Config, project_id: &str, rel: &str, mark: Mark) -> Result<()> {
    ensure_project(cfg, project_id)?;
    ensure_color(&mark.color)?;
    if mark.id.is_empty() {
        bail!("The highlight has no id" | "高亮缺少 id");
    }
    if mark.text.trim().is_empty() {
        bail!("The highlighted text can’t be empty" | "高亮文本不能为空");
    }
    if mark.text.chars().count() > MAX_TEXT {
        bail!(
            "The selection is too long. The limit is {MAX_TEXT} characters"
                | "选中的文字太长，最多 {MAX_TEXT} 字"
        );
    }
    // 到上限就拒绝，而不是让 remember_mark 悄悄丢最旧的那条 —— 丢掉的可能是带批注的
    let count = cfg
        .ui_state
        .marks_by_doc
        .get(project_id)
        .and_then(|l| l.iter().find(|(r, _)| r == rel))
        .map_or(0, |(_, ms)| ms.iter().filter(|m| m.id != mark.id).count());
    if count >= MARK_KEEP {
        bail!(
            "This document has reached the limit of {MARK_KEEP} highlights. Delete some first"
                | "这篇文档的高亮已达上限（{MARK_KEEP} 条），请先删掉一些"
        );
    }
    cfg.ui_state.remember_mark(project_id, rel, mark);
    Ok(())
}

pub fn update(
    cfg: &mut Config,
    project_id: &str,
    rel: &str,
    id: &str,
    color: &str,
    note: Option<String>,
) -> Result<()> {
    ensure_project(cfg, project_id)?;
    ensure_color(color)?;
    // 空批注与无批注是一回事，统一存 None，前端才能据此判断要不要画批注标记
    let note = note.filter(|n| !n.trim().is_empty());
    cfg.ui_state.update_mark(project_id, rel, id, color, note);
    Ok(())
}

pub fn remove(cfg: &mut Config, project_id: &str, rel: &str, id: &str) -> Result<()> {
    ensure_project(cfg, project_id)?;
    cfg.ui_state.remove_mark(project_id, rel, id);
    Ok(())
}

pub fn read_update(
    cfg: &mut Config,
    project_id: &str,
    rel: &str,
    status: &str,
    percent: u8,
) -> Result<()> {
    ensure_project(cfg, project_id)?;
    if status != "reading" && status != "done" {
        bail!("Unknown reading status: {status}" | "未知的阅读状态：{status}");
    }
    cfg.ui_state
        .remember_read(project_id, rel, status, percent.min(100));
    Ok(())
}

/// 一条带归属信息的标注，供 ⌘K 的标注范围列出来。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkHit {
    pub project_id: String,
    pub project_name: String,
    pub space_id: String,
    pub rel: String,
    /// 文档标题。取扫描缓存里的，没缓存就用文件名 —— 不为了标题去读盘
    pub title: String,
    pub mark: Mark,
}

/// 文件名去掉扩展名，作为没有扫描缓存时的标题。
fn stem(rel: &str) -> String {
    let name = rel.rsplit('/').next().unwrap_or(rel);
    name.strip_suffix(".md")
        .or_else(|| name.strip_suffix(".markdown"))
        .unwrap_or(name)
        .to_string()
}

/// 列出范围内全部标注，按创建时间倒序。`project_id` 优先于 `space_id`，两者都空则是全部 ——
/// 与 `search::Scope` 同一套语义。量级是几十到几百条，过滤交给前端做。
pub fn list(
    cfg: &Config,
    index: &Index,
    space_id: Option<&str>,
    project_id: Option<&str>,
) -> Vec<MarkHit> {
    let mut out = Vec::new();
    for p in &cfg.projects {
        if let Some(pid) = project_id {
            if p.id != pid {
                continue;
            }
        } else if let Some(sid) = space_id {
            if p.space_id != sid {
                continue;
            }
        }
        let Some(docs) = cfg.ui_state.marks_by_doc.get(&p.id) else {
            continue;
        };
        let scan = index.cached(&p.id);
        for (rel, marks) in docs {
            let title = scan
                .as_ref()
                .and_then(|s| s.flat.iter().find(|d| &d.rel == rel))
                .map(|d| d.title.clone())
                .unwrap_or_else(|| stem(rel));
            for m in marks {
                out.push(MarkHit {
                    project_id: p.id.clone(),
                    project_name: p.name.clone(),
                    space_id: p.space_id.clone(),
                    rel: rel.clone(),
                    title: title.clone(),
                    mark: m.clone(),
                });
            }
        }
    }
    out.sort_by_key(|h| std::cmp::Reverse(h.mark.created_at));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::space;

    fn cfg_with_project() -> (Config, String) {
        let mut cfg = Config::default();
        let s = space::add(&mut cfg, "S").unwrap();
        let root = std::env::temp_dir().join(format!("readout-marks-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let p = crate::project::add(&mut cfg, &s.id, root.to_str().unwrap(), None).unwrap();
        (cfg, p.id)
    }

    fn mark(text: &str) -> Mark {
        Mark {
            id: "m1".into(),
            line: 1,
            text: text.into(),
            color: "amber".into(),
            offset: None,
            note: None,
            created_at: 0,
        }
    }

    #[test]
    fn rejects_unknown_project_empty_text_and_bad_color() {
        let (mut cfg, pid) = cfg_with_project();
        assert!(add(&mut cfg, "nope", "a.md", mark("x")).is_err());
        assert!(add(&mut cfg, &pid, "a.md", mark("  \n")).is_err());
        let mut bad = mark("x");
        bad.color = "neon".into();
        assert!(add(&mut cfg, &pid, "a.md", bad).is_err());
        assert!(add(&mut cfg, &pid, "a.md", mark("x")).is_ok());
        assert!(read_update(&mut cfg, &pid, "a.md", "skimmed", 10).is_err());
        assert!(read_update(&mut cfg, "nope", "a.md", "reading", 10).is_err());
    }

    #[test]
    fn refuses_beyond_per_doc_cap_instead_of_dropping() {
        let (mut cfg, pid) = cfg_with_project();
        for i in 0..MARK_KEEP {
            let mut m = mark("x");
            m.id = format!("m{i}");
            add(&mut cfg, &pid, "a.md", m).unwrap();
        }
        let mut extra = mark("x");
        extra.id = "overflow".into();
        let err = add(&mut cfg, &pid, "a.md", extra).unwrap_err();
        assert!(err.to_string().contains("limit"), "{err}");
        // 同 id 更新不算新增，仍然允许
        let mut again = mark("y");
        again.id = "m0".into();
        add(&mut cfg, &pid, "a.md", again).unwrap();
        let ms = &cfg.ui_state.marks_by_doc[&pid][0].1;
        assert_eq!(ms.len(), MARK_KEEP);
        assert!(ms.iter().any(|m| m.id == "m0" && m.text == "y"));
    }

    #[test]
    fn list_scopes_by_project_or_space_and_sorts_newest_first() {
        let (mut cfg, pid) = cfg_with_project();
        // 第二个空间里再挂一个工程
        let s2 = space::add(&mut cfg, "S2").unwrap();
        let root2 = std::env::temp_dir().join(format!("readout-marks2-{}", std::process::id()));
        std::fs::create_dir_all(&root2).unwrap();
        let p2 = crate::project::add(&mut cfg, &s2.id, root2.to_str().unwrap(), None).unwrap();

        let mut a = mark("早");
        a.created_at = 1;
        let mut b = mark("晚");
        b.id = "m2".into();
        b.created_at = 2;
        add(&mut cfg, &pid, "docs/a.md", a).unwrap();
        add(&mut cfg, &pid, "docs/a.md", b).unwrap();
        add(&mut cfg, &p2.id, "b.md", mark("别处")).unwrap();

        let index = Index::default();
        let all = list(&cfg, &index, None, None);
        assert_eq!(all.len(), 3);
        assert_eq!(all[0].mark.text, "晚", "新的排前面");
        // 没有扫描缓存：标题退到文件名
        assert_eq!(all[0].title, "a");

        let sid = cfg
            .projects
            .iter()
            .find(|p| p.id == pid)
            .unwrap()
            .space_id
            .clone();
        assert_eq!(list(&cfg, &index, Some(&sid), None).len(), 2);
        assert_eq!(list(&cfg, &index, None, Some(&p2.id)).len(), 1);
        // project 优先于 space：给了别的空间 id 也只看这个工程
        assert_eq!(list(&cfg, &index, Some(&sid), Some(&p2.id)).len(), 1);
    }

    #[test]
    fn update_normalizes_blank_note_to_none() {
        let (mut cfg, pid) = cfg_with_project();
        add(&mut cfg, &pid, "a.md", mark("x")).unwrap();
        update(&mut cfg, &pid, "a.md", "m1", "green", Some("  ".into())).unwrap();
        let m = &cfg.ui_state.marks_by_doc[&pid][0].1[0];
        assert_eq!(m.color, "green");
        assert!(m.note.is_none());
        update(&mut cfg, &pid, "a.md", "m1", "green", Some("看这里".into())).unwrap();
        assert_eq!(
            cfg.ui_state.marks_by_doc[&pid][0].1[0].note.as_deref(),
            Some("看这里")
        );
        remove(&mut cfg, &pid, "a.md", "m1").unwrap();
        assert!(cfg.ui_state.marks_by_doc[&pid][0].1.is_empty());
    }
}
