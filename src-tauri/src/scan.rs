//! Markdown 扫描 —— 「哪些文件算文档」的唯一真源。
//!
//! 跳过规则两条：
//!   1) 跳过所有 `.` 开头的目录（.git / .venv / .next / .dart_tool …）
//!   2) 跳过依赖与构建产物目录（node_modules / dist / target …，见 config::DEFAULT_EXCLUDE_DIRS）
//!
//! 规则**只作用于被扫目录的下级**：挂载点自身叫什么都照扫 ——
//! 想专门挂 node_modules 看三方文档，把它设成挂载根即可。

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant};

use ignore::WalkBuilder;
use rayon::prelude::*;
use serde::Serialize;

use crate::bail;
use crate::error::{Error, Result};

/// 认作文档的扩展名。
const MD_EXTS: &[&str] = &["md", "markdown", "mdx"];

/// 提取标题时最多读多少字节。标题总在文件开头，读全文纯属浪费。
const TITLE_PROBE_BYTES: usize = 8 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocMeta {
    /// 项目内相对路径，永远用 `/` 分隔（前端拼 URL / 显示副标题都依赖这点）。
    pub rel: String,
    /// 展示名：front matter title > 首个 H1 > 文件名（去扩展名）。
    pub title: String,
    pub mtime: i64,
    pub size: u64,
}

/// 目录树节点。`rel` 为空字符串表示项目根。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirNode {
    pub name: String,
    pub rel: String,
    pub dirs: Vec<DirNode>,
    pub files: Vec<DocMeta>,
}

/// 扫描结果：一次遍历同时供「树」和「平铺」两种视图使用。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    /// 按 mtime 降序的扁平列表（栏 2 的平铺视图）。
    pub flat: Vec<DocMeta>,
    /// 目录树（栏 2 的「树」视图）。
    pub tree: DirNode,
    /// 根目录下的入口文档（见 `pick_entry`）。没开标签时切到这个工程，前端自动打开它。
    pub entry: Option<String>,
}

fn is_markdown(p: &Path) -> bool {
    p.extension()
        .and_then(|e| e.to_str())
        .map(|e| MD_EXTS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// 从文件开头提取标题。依次尝试 YAML front matter 的 title、首个 `# H1`。
fn extract_title(path: &Path) -> Option<String> {
    use std::io::Read;

    let mut buf = vec![0u8; TITLE_PROBE_BYTES];
    let mut f = std::fs::File::open(path).ok()?;
    let n = f.read(&mut buf).ok()?;
    title_in(&String::from_utf8_lossy(&buf[..n]))
}

/// 正文已经读进内存时算标题（`doc_read` 用）。只看开头同样多的字节，
/// 否则一篇没有 H1 的长文档，标签上的名字会和栏 2 里的不一样。
pub(crate) fn title_of_text(text: &str, rel: &str) -> String {
    let mut end = text.len().min(TITLE_PROBE_BYTES);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    title_in(&text[..end]).unwrap_or_else(|| file_stem(rel))
}

fn title_in(head: &str) -> Option<String> {
    let mut lines = head.lines().peekable();

    // front matter：首行是 --- 时，在闭合前找 title:
    if lines.peek().map(|l| l.trim_end()) == Some("---") {
        lines.next();
        for line in lines.by_ref() {
            let t = line.trim_end();
            if t == "---" || t == "..." {
                break;
            }
            if let Some(v) = t.strip_prefix("title:") {
                let v = v.trim().trim_matches(['"', '\'']).trim();
                if !v.is_empty() {
                    return Some(v.to_string());
                }
            }
        }
    }

    // 首个 ATX H1。跳过代码围栏内的 `#`（否则 ```# 注释``` 会被误认成标题）。
    let mut in_fence = false;
    for line in lines {
        let t = line.trim();
        if t.starts_with("```") || t.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        if let Some(rest) = t.strip_prefix("# ") {
            let title = rest.trim().trim_end_matches('#').trim();
            if !title.is_empty() {
                return Some(title.to_string());
            }
        }
    }
    None
}

fn file_stem(rel: &str) -> String {
    Path::new(rel)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| rel.to_string())
}

/// 遍历项目目录，收集所有 markdown 的相对路径 + mtime + size。
fn collect(root: &Path, excludes: &[String], use_gitignore: bool) -> Vec<(String, i64, u64)> {
    collect_within(root, excludes, use_gitignore, None).0
}

/// 带时间预算的 `collect`。返回值第二项为 true 表示预算耗尽、结果不完整。
///
/// `pub(crate)` 是给 `discover.rs` 用的：发现文档簇要按目录统计篇数，
/// 但「什么算文档、跳过哪些目录」必须仍然只有这一处定义 —— 两套规则一旦分叉，
/// 发现页说有 24 篇、挂上去只扫出 20 篇，用户会以为工具在骗人。
///
/// 给自动发现用：用户在对话框里选到 `~` 这种大筐时，与其走完整个家目录，
/// 不如到点就停并告诉他「太大了，只看了一部分」。挂载后的正式扫描不设预算 ——
/// 那时目录已经是用户确认过的。
pub(crate) fn collect_within(
    root: &Path,
    excludes: &[String],
    use_gitignore: bool,
    budget: Option<Duration>,
) -> (Vec<(String, i64, u64)>, bool) {
    let excl: HashSet<String> = excludes.iter().cloned().collect();
    let started = Instant::now();

    let mut wb = WalkBuilder::new(root);
    wb.hidden(true) // 跳过 . 开头
        .git_ignore(use_gitignore)
        .git_global(use_gitignore)
        .git_exclude(use_gitignore)
        .parents(use_gitignore)
        .require_git(false)
        .follow_links(false) // 防软链成环
        .filter_entry(move |e| {
            // depth 0 是挂载点自身，无论叫什么都放行
            if e.depth() == 0 {
                return true;
            }
            if e.file_type().is_some_and(|t| t.is_dir()) {
                let name = e.file_name().to_string_lossy();
                return !excl.contains(name.as_ref());
            }
            true
        });

    let mut out = Vec::new();
    let mut truncated = false;
    for entry in wb.build().flatten() {
        if budget.is_some_and(|b| started.elapsed() > b) {
            truncated = true;
            break;
        }
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        let path = entry.path();
        if !is_markdown(path) {
            continue;
        }
        let Ok(rel) = path.strip_prefix(root) else {
            continue;
        };
        let rel = rel.to_string_lossy().replace('\\', "/");
        let (mtime, size) = entry
            .metadata()
            .ok()
            .map(|m| (mtime_of(&m), m.len()))
            .unwrap_or((0, 0));
        out.push((rel, mtime, size));
    }
    (out, truncated)
}

/// 元数据里的修改时间，unix 秒；取不到就是 0。
/// 扫描、读取、轮询三处都要它，统一在这里免得三种取整方式各不相同。
pub fn mtime_of(m: &std::fs::Metadata) -> i64 {
    m.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 猜项目入口文档：根目录下文件名是 readme / index / home 的那篇（不区分大小写）。
fn pick_entry(flat: &[DocMeta]) -> Option<String> {
    const CANDIDATES: &[&str] = &["readme", "index", "home"];
    flat.iter()
        .filter(|d| !d.rel.contains('/'))
        .find(|d| CANDIDATES.contains(&file_stem(&d.rel).to_ascii_lowercase().as_str()))
        .map(|d| d.rel.clone())
}

/// 由扁平列表构建目录树。目录按名排序，文件按标题排序 —— 树视图看的是结构，
/// 用 mtime 排会让同一目录下的文件位置天天变，反而找不到。
fn build_tree(root_name: &str, flat: &[DocMeta]) -> DirNode {
    let mut root = DirNode {
        name: root_name.to_string(),
        rel: String::new(),
        dirs: Vec::new(),
        files: Vec::new(),
    };

    for doc in flat {
        let segs: Vec<&str> = doc.rel.split('/').collect();
        let mut node = &mut root;
        for (i, seg) in segs.iter().enumerate() {
            if i == segs.len() - 1 {
                node.files.push(doc.clone());
            } else {
                let rel = segs[..=i].join("/");
                let pos = node.dirs.iter().position(|d| d.name == *seg);
                let idx = match pos {
                    Some(p) => p,
                    None => {
                        node.dirs.push(DirNode {
                            name: (*seg).to_string(),
                            rel,
                            dirs: Vec::new(),
                            files: Vec::new(),
                        });
                        node.dirs.len() - 1
                    }
                };
                node = &mut node.dirs[idx];
            }
        }
    }

    fn sort_rec(n: &mut DirNode) {
        n.dirs.sort_by(|a, b| natural_cmp(&a.name, &b.name));
        n.files.sort_by(|a, b| natural_cmp(&a.title, &b.title));
        for d in &mut n.dirs {
            sort_rec(d);
        }
    }
    sort_rec(&mut root);
    root
}

/// 大小写不敏感的排序，中文按 Unicode 序（够用；真要拼音序得引入 ICU，不值）。
fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.to_lowercase().cmp(&b.to_lowercase()).then(a.cmp(b))
}

/// 扫描一个项目。标题提取是 IO 密集的，用 rayon 并行 —— 400 篇文档从
/// 串行的几百毫秒降到几十毫秒。
pub fn scan(root: &Path, root_name: &str, excludes: &[String], use_gitignore: bool) -> ScanResult {
    let raw = collect(root, excludes, use_gitignore);

    let mut flat: Vec<DocMeta> = raw
        .into_par_iter()
        .map(|(rel, mtime, size)| {
            let title = extract_title(&root.join(&rel)).unwrap_or_else(|| file_stem(&rel));
            DocMeta {
                rel,
                title,
                mtime,
                size,
            }
        })
        .collect();

    let tree = build_tree(root_name, &flat);
    // 平铺视图按最近修改倒序 —— 正在写的文档永远在最上面
    flat.sort_by_key(|d| std::cmp::Reverse(d.mtime));
    let entry = pick_entry(&flat);

    ScanResult { flat, tree, entry }
}

/// 把项目内相对路径解析成绝对路径，并确保没有逃出项目根。
///
/// 这是本地应用真正的攻击面：一篇 markdown 里写 `[x](../../../.ssh/id_rsa)`，
/// 若不校验就会被当成文档读出来。用 canonicalize 后比较前缀，
/// 能同时挡住 `..` 与指向外部的软链。
///
/// canonicalize 一律用 `dunce` 而不是 std：Windows 上 std 返回 `\\?\C:\...` 这种 verbatim 路径，
/// 复制给用户、交给编辑器 / 资源管理器、按路径编码去找 agent 记忆目录都会出错。
/// dunce 在能安全还原时给出普通的 `C:\...`，其他平台上与 std 完全相同。
/// 全仓库所有 canonicalize 都得走它 —— 一边带前缀一边不带，前缀比较就对不上了。
pub fn resolve_in_root(root: &Path, rel: &str) -> Result<PathBuf> {
    if rel.is_empty() {
        bail!("The path is empty" | "路径为空");
    }
    // 先做一次廉价的语法检查，避免把明显恶意的路径喂给文件系统
    let candidate = PathBuf::from(rel);
    if candidate.is_absolute()
        || candidate
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::Prefix(_)))
    {
        bail!("Invalid path: {rel}" | "非法路径：{rel}");
    }

    let root_canon = dunce::canonicalize(root).map_err(|_| {
        Error::msg(crate::l10n!(
            "Could not access the project folder: {}" | "项目目录不可访问：{}",
            root.display()
        ))
    })?;
    let full = dunce::canonicalize(root_canon.join(&candidate))
        .map_err(|_| Error::msg(crate::l10n!("File not found: {rel}" | "文件不存在：{rel}")))?;

    if !full.starts_with(&root_canon) {
        bail!("The path is outside the project: {rel}" | "路径越界：{rel}");
    }
    Ok(full)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn tmpdir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("readout-test-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn skips_hidden_and_excluded_dirs() {
        let root = tmpdir("skip");
        fs::create_dir_all(root.join("docs")).unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join("README.md"), "# 首页").unwrap();
        fs::write(root.join("docs/a.md"), "# 甲").unwrap();
        fs::write(root.join("node_modules/pkg/README.md"), "# 三方").unwrap();
        fs::write(root.join(".git/x.md"), "# 隐藏").unwrap();

        let excludes: Vec<String> = crate::config::DEFAULT_EXCLUDE_DIRS
            .iter()
            .map(|s| s.to_string())
            .collect();
        let r = scan(&root, "t", &excludes, false);

        let rels: HashSet<&str> = r.flat.iter().map(|d| d.rel.as_str()).collect();
        assert_eq!(rels, HashSet::from(["README.md", "docs/a.md"]));
        assert_eq!(r.entry.as_deref(), Some("README.md"));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn title_prefers_frontmatter_then_h1_then_filename() {
        let root = tmpdir("title");
        fs::write(root.join("fm.md"), "---\ntitle: 来自 FM\n---\n\n# 被忽略\n").unwrap();
        fs::write(root.join("h1.md"), "一些前言\n\n# 真标题\n").unwrap();
        fs::write(root.join("none.md"), "没有标题的正文\n").unwrap();
        // 代码围栏里的 # 不能被当成标题
        fs::write(root.join("fence.md"), "```sh\n# 这是注释\n```\n\n# 真的\n").unwrap();

        let r = scan(&root, "t", &[], false);
        let by_rel: std::collections::HashMap<_, _> = r
            .flat
            .iter()
            .map(|d| (d.rel.as_str(), d.title.as_str()))
            .collect();
        assert_eq!(by_rel["fm.md"], "来自 FM");
        assert_eq!(by_rel["h1.md"], "真标题");
        assert_eq!(by_rel["none.md"], "none");
        assert_eq!(by_rel["fence.md"], "真的");

        // doc_read 走的是内存里的正文，结果必须和扫描一致，否则标签和栏 2 叫法不同
        for (rel, title) in &by_rel {
            let text = fs::read_to_string(root.join(rel)).unwrap();
            assert_eq!(title_of_text(&text, rel), *title, "{rel}");
        }
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn tree_nests_by_directory() {
        let root = tmpdir("tree");
        fs::create_dir_all(root.join("design/db")).unwrap();
        fs::write(root.join("design/db/er.md"), "# ER").unwrap();
        fs::write(root.join("design/arch.md"), "# 架构").unwrap();
        fs::write(root.join("top.md"), "# 顶层").unwrap();

        let r = scan(&root, "proj", &[], false);
        assert_eq!(r.tree.name, "proj");
        assert_eq!(r.tree.files.len(), 1); // top.md
        assert_eq!(r.tree.dirs.len(), 1);
        let design = &r.tree.dirs[0];
        assert_eq!(design.rel, "design");
        assert_eq!(design.files.len(), 1); // arch.md
        assert_eq!(design.dirs[0].rel, "design/db");
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn resolve_rejects_escapes() {
        let root = tmpdir("resolve");
        fs::write(root.join("ok.md"), "# ok").unwrap();
        assert!(resolve_in_root(&root, "ok.md").is_ok());
        assert!(resolve_in_root(&root, "../etc/passwd").is_err());
        assert!(resolve_in_root(&root, "/etc/passwd").is_err());
        assert!(resolve_in_root(&root, "").is_err());
        fs::remove_dir_all(&root).unwrap();
    }

    /// 语法检查拦不住软链：路径里没有 `..`，解开之后却在根外面。靠 canonicalize 后比前缀挡住。
    /// 只在 unix 上测（Windows 建软链要管理员权限）。
    #[cfg(unix)]
    #[test]
    fn resolve_rejects_symlink_pointing_outside() {
        let base = tmpdir("symlink");
        let root = base.join("root");
        fs::create_dir_all(&root).unwrap();
        fs::write(base.join("secret.md"), "# 外面").unwrap();
        fs::write(root.join("inside.md"), "# 里面").unwrap();
        std::os::unix::fs::symlink(base.join("secret.md"), root.join("leak.md")).unwrap();
        std::os::unix::fs::symlink(&base, root.join("up")).unwrap();
        std::os::unix::fs::symlink(root.join("inside.md"), root.join("alias.md")).unwrap();

        assert!(resolve_in_root(&root, "leak.md").is_err());
        assert!(resolve_in_root(&root, "up/secret.md").is_err());
        // 指向根内的软链照常放行
        assert!(resolve_in_root(&root, "alias.md").is_ok());
        fs::remove_dir_all(&base).unwrap();
    }
}

/// 真实语料的性能实测。指定一个含多个工程子目录的路径来跑：
/// `READOUT_BENCH_DIR=~/code cargo test --lib bench_real_corpus -- --ignored --nocapture`
#[cfg(test)]
mod bench {
    use super::*;
    use std::fs;

    #[test]
    #[ignore]
    fn bench_real_corpus() {
        let excludes: Vec<String> = crate::config::DEFAULT_EXCLUDE_DIRS
            .iter()
            .map(|s| s.to_string())
            .collect();
        let Ok(dir) = std::env::var("READOUT_BENCH_DIR") else {
            eprintln!("跳过：未设置 READOUT_BENCH_DIR");
            return;
        };
        let sites = crate::project::expand_tilde(&dir);
        let Ok(rd) = fs::read_dir(&sites) else {
            eprintln!("跳过：{} 不存在", sites.display());
            return;
        };

        let mut total_files = 0usize;
        let t0 = std::time::Instant::now();
        for e in rd.flatten() {
            let p = e.path();
            if !p.is_dir() {
                continue;
            }
            let name = e.file_name().to_string_lossy().to_string();
            let t = std::time::Instant::now();
            let r = scan(&p, &name, &excludes, false);
            total_files += r.flat.len();
            println!(
                "  {:22} {:4} 篇  {:>6.1} ms  entry={:?}",
                name,
                r.flat.len(),
                t.elapsed().as_secs_f64() * 1000.0,
                r.entry
            );
        }
        println!(
            "合计 {} 篇，全量扫描 {:.1} ms",
            total_files,
            t0.elapsed().as_secs_f64() * 1000.0
        );
    }
}
