//! 跨挂载点的链接解析。
//!
//! 「拆分挂载」可以把一个 monorepo 拆成多个簇分别挂载，而路径安全边界又规定
//! 相对路径不能逃出挂载点 —— 两个各自正确的设计叠在一起，`../../docs/x.md`
//! 这类跨簇链接就一律失效了。这里补上中间那一跳：把链接目标解析成绝对路径，
//! 再看它落在**哪个已知的根**里，落在哪就以那个根的 `(id, rel)` 返回。
//! 「根」既包括已挂载的工程，也包括从系统「打开方式」进来的临时根（见 `opened.rs`），
//! 所以入参是根表而不是 `Config`。绝对路径仍然不出 Rust 进程。

use std::path::{Path, PathBuf};

use percent_encoding::percent_decode_str;
use serde::Serialize;

use crate::opened::locate;

/// 链接落在哪个根的哪篇文档上，前端拿它直接 `openDoc`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkTarget {
    pub project_id: String,
    pub rel: String,
}

/// 纯词法归一化：处理 `.` 与 `..`，不碰文件系统。
/// 这一步允许越过根 —— 越过之后落在哪个工程，正是下一步要回答的。
fn lexical_join(base_dir: &Path, target: &str) -> PathBuf {
    let mut out = base_dir.to_path_buf();
    for seg in target.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                out.pop();
            }
            s => out.push(s),
        }
    }
    out
}

/// 链接目标可能指向的文件，按优先级排：原样 → 补扩展名 → 当目录找入口文档。
/// 与前端 `docLinks.ts` 同一套规则 —— 省略扩展名、链到目录都是文档站里的常见写法。
/// 大小写不在这里处理：macOS 的文件系统本就不区分。
/// `named` = 链接末段是个名字；`./`、`..` 这类末段是目录本身，补扩展名会拼出它的兄弟文件。
fn candidates(base: &Path, named: bool) -> Vec<PathBuf> {
    let is_doc = base
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| DOC_EXTS.iter().any(|d| e.eq_ignore_ascii_case(d)));
    let mut out = vec![base.to_path_buf()];
    if is_doc {
        return out;
    }
    if named {
        for ext in DOC_EXTS {
            let mut p = base.as_os_str().to_owned();
            p.push(format!(".{ext}"));
            out.push(PathBuf::from(p));
        }
    }
    out.extend(INDEX_FILES.iter().map(|n| base.join(n)));
    out
}

const DOC_EXTS: [&str; 3] = ["md", "markdown", "mdx"];
const INDEX_FILES: [&str; 4] = ["README.md", "readme.md", "Readme.md", "index.md"];

/// 解析结果。图片需要区分「文件不存在」和「文件在、但不在任何已挂载的工程里」——
/// 前者是文档写错了，后者是该去挂载那个目录，给用户的提示不一样。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum Resolved {
    #[serde(rename_all = "camelCase")]
    Found {
        project_id: String,
        rel: String,
    },
    /// 文件存在，但落在所有已知根之外
    Unmounted,
    Missing,
}

/// 链接目标写成了绝对路径时是哪一种。
enum Abs {
    /// `C:/x`、`//server/share/x`（反斜杠已换成 `/`）。只在 Windows 上有意义
    Windows,
    /// `/x`：既可能是「相对挂载根」，也可能是 macOS / Linux 的绝对路径
    Slash,
    No,
}

fn abs_kind(p: &str) -> Abs {
    let b = p.as_bytes();
    let drive = b.len() >= 2
        && b[0].is_ascii_alphabetic()
        && b[1] == b':'
        && (b.len() == 2 || b[2] == b'/');
    if drive || p.starts_with("//") {
        Abs::Windows
    } else if p.starts_with('/') {
        Abs::Slash
    } else {
        Abs::No
    }
}

/// 把 href / src 原文整理成可以拿去找文件的形式，按优先级排。
///
/// 顺序有讲究：**先解码、再把反斜杠换成 `/`**。渲染器会把 `\` 编码成 `%5C`，
/// 先换后解的话 `..%5Cimg%5Ca.png` 解码出来仍是反斜杠，`..` 认不出来、整段被当成一个文件名。
/// 解码后找不到再按原文试一次，照顾文件名里本来就带 `%` 的。
/// `file://` 地址剥成路径：`file:///C:/x` → `C:/x`，`file:///Users/x` → `/Users/x`，`file://host/x` → `//host/x`。
fn target_forms(target: &str) -> Vec<String> {
    let raw = target.split(['#', '?']).next().unwrap_or("");
    let raw = match raw.get(..7) {
        Some(head) if head.eq_ignore_ascii_case("file://") => {
            let rest = &raw[7..];
            match rest.strip_prefix('/') {
                Some(after)
                    if matches!(abs_kind(after), Abs::Windows) && !after.starts_with('/') =>
                {
                    after.to_string()
                }
                Some(_) => rest.to_string(),
                None => format!("//{rest}"),
            }
        }
        _ => raw.to_string(),
    };
    let decoded = percent_decode_str(&raw)
        .decode_utf8()
        .map_or_else(|_| raw.clone(), |c| c.into_owned())
        .replace('\\', "/");
    let plain = raw.replace('\\', "/");
    if decoded == plain {
        vec![decoded]
    } else {
        vec![decoded, plain]
    }
}

/// 解析 `from_rel` 所在文档里写的 `target`。`from_root` 是这篇文档所属根的目录，
/// `roots` 是所有可以落脚的根（工程 + 临时根）。
///
/// 写法都认：相对当前文档、`/` 开头（相对挂载根）、绝对路径（Typora 在没设「复制到 assets」时插的就是它）。
/// 绝对路径同样只能落在已知根内 —— 这里只是把它换算成 `(id, rel)`，读文件仍走 `resolve_in_root`。
pub fn resolve_full(
    roots: &[(String, PathBuf)],
    from_root: &Path,
    from_rel: &str,
    target: &str,
) -> Resolved {
    let Ok(root) = dunce::canonicalize(from_root) else {
        return Resolved::Missing;
    };
    let from_dir = Path::new(from_rel).parent().unwrap_or(Path::new(""));
    let mut exists = false;
    for clean in target_forms(target) {
        if clean.is_empty() {
            continue;
        }
        let bases: Vec<PathBuf> = match abs_kind(&clean) {
            // 别的系统上这种路径不可能存在；当相对路径拼会落到进程的工作目录去
            Abs::Windows if !cfg!(windows) => continue,
            Abs::Windows => vec![PathBuf::from(&clean)],
            // 先按约定当「相对挂载根」，找不到再当绝对路径（Windows 上 `/x` 是当前盘符的根，没有意义）
            Abs::Slash => {
                let mut v = vec![root.join(clean.trim_start_matches('/'))];
                if !cfg!(windows) {
                    v.push(PathBuf::from(&clean));
                }
                v
            }
            Abs::No => vec![lexical_join(&root.join(from_dir), &clean)],
        };
        let tail = clean.rsplit('/').next().unwrap_or("");
        let named = !matches!(tail, "" | "." | "..");
        for base in bases {
            for cand in candidates(&base, named) {
                let Ok(full) = dunce::canonicalize(&cand) else {
                    continue;
                };
                if !full.is_file() {
                    continue;
                }
                exists = true;
                if let Some((project_id, rel)) = locate(
                    roots.iter().map(|(id, p)| (id.as_str(), p.as_path())),
                    &full,
                ) {
                    return Resolved::Found { project_id, rel };
                }
            }
        }
    }
    if exists {
        Resolved::Unmounted
    } else {
        Resolved::Missing
    }
}

/// 只关心「落在哪」的调用方（文档链接）用这个：不存在与未挂载都是 None。
pub fn resolve(
    roots: &[(String, PathBuf)],
    from_root: &Path,
    from_rel: &str,
    target: &str,
) -> Option<LinkTarget> {
    match resolve_full(roots, from_root, from_rel, target) {
        Resolved::Found { project_id, rel } => Some(LinkTarget { project_id, rel }),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn tmpdir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("readout-links-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        dunce::canonicalize(d).unwrap()
    }

    fn root(id: &str, path: &Path) -> (String, PathBuf) {
        (id.to_string(), path.to_path_buf())
    }

    #[test]
    fn crosses_into_sibling_mount() {
        let base = tmpdir("sibling");
        fs::create_dir_all(base.join("a/docs")).unwrap();
        fs::create_dir_all(base.join("b")).unwrap();
        fs::write(base.join("a/docs/x.md"), "# x").unwrap();
        fs::write(base.join("b/y.md"), "# y").unwrap();
        let roots = vec![root("a", &base.join("a")), root("b", &base.join("b"))];
        let a = base.join("a");

        let hit = resolve(&roots, &a, "docs/x.md", "../../b/y.md").unwrap();
        assert_eq!(hit.project_id, "b");
        assert_eq!(hit.rel, "y.md");
        // 同工程内的链接照常解析，且带锚点也能处理
        let same = resolve(&roots, &a, "docs/x.md", "./x.md#sec").unwrap();
        assert_eq!(
            (same.project_id.as_str(), same.rel.as_str()),
            ("a", "docs/x.md")
        );
        // 指向未挂载目录 / 不存在的文件都是 None
        fs::write(base.join("stray.md"), "").unwrap();
        assert!(resolve(&roots, &a, "docs/x.md", "../../stray.md").is_none());
        assert!(resolve(&roots, &a, "docs/x.md", "nope.md").is_none());
    }

    #[test]
    fn prefers_deepest_mount() {
        let base = tmpdir("nested");
        fs::create_dir_all(base.join("mono/pkg/docs")).unwrap();
        fs::write(base.join("mono/pkg/docs/z.md"), "").unwrap();
        fs::write(base.join("mono/top.md"), "").unwrap();
        let roots = vec![
            root("mono", &base.join("mono")),
            root("pkg", &base.join("mono/pkg")),
        ];
        let hit = resolve(&roots, &base.join("mono"), "top.md", "pkg/docs/z.md").unwrap();
        assert_eq!(
            (hit.project_id.as_str(), hit.rel.as_str()),
            ("pkg", "docs/z.md")
        );
    }

    #[test]
    fn tolerates_common_link_styles() {
        let base = tmpdir("styles");
        let p = base.join("p");
        fs::create_dir_all(p.join("docs/guide")).unwrap();
        fs::write(p.join("docs/多副本 方案.md"), "").unwrap();
        fs::write(p.join("docs/setup.md"), "").unwrap();
        fs::write(p.join("docs/guide/README.md"), "").unwrap();
        fs::write(p.join("docs/100%.md"), "").unwrap();
        fs::write(base.join("p.md"), "").unwrap();
        let roots = vec![root("p", &p), root("outer", &base)];
        let rel = |t: &str| resolve(&roots, &p, "docs/a.md", t).map(|h| h.rel);

        // 渲染器给中文与空格做了百分号编码
        let enc = "%E5%A4%9A%E5%89%AF%E6%9C%AC%20%E6%96%B9%E6%A1%88.md";
        assert_eq!(rel(enc).as_deref(), Some("docs/多副本 方案.md"));
        assert_eq!(
            rel("多副本 方案.md").as_deref(),
            Some("docs/多副本 方案.md")
        );
        // 省略扩展名、指向目录、反斜杠
        assert_eq!(rel("setup").as_deref(), Some("docs/setup.md"));
        assert_eq!(rel("guide/").as_deref(), Some("docs/guide/README.md"));
        assert_eq!(rel("guide").as_deref(), Some("docs/guide/README.md"));
        assert_eq!(
            rel(r"guide\README.md").as_deref(),
            Some("docs/guide/README.md")
        );
        // 文件名本身带 %：解码失败或解码后找不到时按原文
        assert_eq!(rel("100%.md").as_deref(), Some("docs/100%.md"));
        assert_eq!(rel("100%25.md").as_deref(), Some("docs/100%.md"));
        // 末段是目录本身时不补扩展名，否则 `../` 会拼出挂载点外的 p.md
        assert!(resolve(&roots, &p, "a.md", "./").is_none());
        assert!(resolve(&roots, &p, "a.md", "..").is_none());
    }

    #[test]
    fn backslash_paths_survive_percent_encoding() {
        let base = tmpdir("backslash");
        let p = base.join("p");
        fs::create_dir_all(p.join("docs")).unwrap();
        fs::create_dir_all(p.join("assets")).unwrap();
        fs::write(p.join("assets/图 1.png"), "").unwrap();
        let roots = vec![root("p", &p)];
        let rel = |t: &str| resolve(&roots, &p, "docs/a.md", t).map(|h| h.rel);
        // Windows 习惯的写法；渲染器给出的是 %5C 编码后的样子，两种都要认得出 `..`
        assert_eq!(
            rel(r"..\assets\图 1.png").as_deref(),
            Some("assets/图 1.png")
        );
        assert_eq!(
            rel("..%5Cassets%5C%E5%9B%BE%201.png").as_deref(),
            Some("assets/图 1.png")
        );
    }

    #[test]
    fn absolute_paths_map_into_mounts() {
        let base = tmpdir("abs");
        let p = base.join("p");
        fs::create_dir_all(p.join("img")).unwrap();
        fs::write(p.join("img/a.png"), "").unwrap();
        fs::write(base.join("outside.png"), "").unwrap();
        let roots = vec![root("p", &p)];
        let full = |t: &str| resolve_full(&roots, &p, "docs/a.md", t);
        let found = Resolved::Found {
            project_id: "p".into(),
            rel: "img/a.png".into(),
        };

        // `/` 开头先按相对挂载根解析，保持原有约定
        assert_eq!(full("/img/a.png"), found);
        let abs = p.join("img/a.png").to_string_lossy().into_owned();
        let out = base.join("outside.png").to_string_lossy().into_owned();
        if cfg!(windows) {
            assert_eq!(full(&abs), found);
        } else {
            // macOS / Linux 的绝对路径、file:// 地址
            assert_eq!(full(&abs), found);
            assert_eq!(full(&format!("file://{abs}")), found);
            assert_eq!(full(&format!("file://{}", abs.replace(' ', "%20"))), found);
            // 盘符路径在这里不可能存在，也不能被当成相对路径拼到工作目录上
            assert_eq!(full("C:/img/a.png"), Resolved::Missing);
        }
        // 文件在、但不在任何挂载里 vs 根本不存在
        assert_eq!(full(&out), Resolved::Unmounted);
        assert_eq!(full("../outside.png"), Resolved::Missing);
        assert_eq!(full("../../outside.png"), Resolved::Unmounted);
        assert_eq!(full("img/nope.png"), Resolved::Missing);
    }

    #[test]
    fn file_urls_become_paths() {
        assert_eq!(target_forms("file:///C:/x/a.png"), vec!["C:/x/a.png"]);
        assert_eq!(
            target_forms("FILE:///Users/x/a.png"),
            vec!["/Users/x/a.png"]
        );
        assert_eq!(
            target_forms("file://nas/share/a.png"),
            vec!["//nas/share/a.png"]
        );
        assert_eq!(target_forms(r"C:\x\a.png#frag"), vec!["C:/x/a.png"]);
    }
}
