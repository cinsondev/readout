//! 「复制给 agent」时写进提示词的文件路径。
//!
//! 默认给绝对路径：用户常把父目录整个挂成一个工程，工程内的相对路径对 agent 的 cwd
//! 往往是错的；agent 也可能跑在另一个仓库里引用这篇文档。只有绝对路径在任何 cwd 下都打得开，
//! 多几十个字符不值一提 —— 这个功能的全部意义就是让 agent 不用猜。
//!
//! 想要短路径的可以切到「相对仓库根」：沿祖先目录找 `.git`（普通仓库是目录，
//! worktree / submodule 是文件，所以只看存在与否）。找不到仓库就退回绝对路径 —— 宁可长，不能错。

use std::path::Path;

/// 设置项 `refPath` 的合法取值。
pub const FORMS: &[&str] = &["absolute", "repo"];

/// 按 `form` 给出路径文本。`repo` 找不到仓库时退回绝对路径，未知取值也按绝对路径处理。
pub fn format(abs: &Path, form: &str) -> String {
    if form == "repo" {
        if let Some(rel) = repo_rel(abs) {
            return rel;
        }
    }
    abs.to_string_lossy().into_owned()
}

/// 相对最近的仓库根的路径，永远用 `/` 分隔（agent 在哪个平台都认）。
fn repo_rel(abs: &Path) -> Option<String> {
    let root = abs.ancestors().skip(1).find(|d| d.join(".git").exists())?;
    let rel = abs.strip_prefix(root).ok()?;
    let parts: Vec<String> = rel
        .iter()
        .map(|c| c.to_string_lossy().into_owned())
        .collect();
    (!parts.is_empty()).then(|| parts.join("/"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn tmpdir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("readout-refpath-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn absolute_is_passthrough() {
        let p = Path::new("/a/b/c.md");
        assert_eq!(format(p, "absolute"), "/a/b/c.md");
    }

    #[test]
    fn repo_form_strips_nearest_git_root() {
        let tmp = tmpdir("repo");
        let outer = tmp.join("code");
        let repo = outer.join("app");
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::create_dir_all(repo.join("docs/design")).unwrap();
        let doc = repo.join("docs/design/auth.md");
        fs::write(&doc, "# x").unwrap();
        assert_eq!(format(&doc, "repo"), "docs/design/auth.md");
    }

    #[test]
    fn worktree_git_file_counts_as_root() {
        let tmp = tmpdir("wt");
        let wt = tmp.join("wt");
        fs::create_dir_all(&wt).unwrap();
        fs::write(wt.join(".git"), "gitdir: ../x").unwrap();
        let doc = wt.join("plan.md");
        fs::write(&doc, "# x").unwrap();
        assert_eq!(format(&doc, "repo"), "plan.md");
    }

    #[test]
    fn falls_back_to_absolute_outside_any_repo() {
        let tmp = tmpdir("loose");
        let doc = tmp.join("loose.md");
        fs::write(&doc, "# x").unwrap();
        // 临时目录的祖先里理论上可能有 .git（极少见），那样这条断言不成立，跳过
        if repo_rel(&doc).is_none() {
            assert_eq!(format(&doc, "repo"), doc.to_string_lossy());
        }
    }
}
