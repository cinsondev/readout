//! 从系统「打开方式」进来的文件。
//!
//! Finder 送来的是一条绝对路径，而前端只认 `(projectId, rel)`。这里把它翻译过去：
//! 落在已挂载工程里的，直接给出那个工程的坐标；不在任何工程里的，
//! 用文件所在目录当作一个**临时根**登记在内存里，不写进配置 —— 用户要的是「看一眼」，
//! 不是「从此挂上」。临时根走的仍是 `resolve_in_root` 那套边界校验，
//! 同目录的相对图片和链接照常可用，越出目录的一律按跨挂载点处理。

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

use parking_lot::Mutex;
use serde::Serialize;

use crate::error::Result;

/// 系统送来、前端还没取走的原始路径。
///
/// 单独成一个受管状态而不并进 `AppState`，是因为冷启动时 Apple Event 先于 `setup` 到达，
/// 那一刻 `AppState` 还没注册；这个队列在 builder 阶段就注册好，任何时刻都收得下。
/// 翻译成 `(projectId, rel)` 推迟到前端来取的时候做，那时配置一定已就绪。
#[derive(Default)]
pub struct OpenQueue(Mutex<Vec<PathBuf>>);

impl OpenQueue {
    /// macOS 由 `RunEvent::Opened` 往里送；Windows / Linux 的「打开方式」把文件放在命令行参数里，见 `files_in_args`
    pub fn push(&self, paths: impl IntoIterator<Item = PathBuf>) {
        self.0.lock().extend(paths);
    }

    pub fn take(&self) -> Vec<PathBuf> {
        std::mem::take(&mut *self.0.lock())
    }
}

/// 从命令行参数里挑出要打开的文件（Windows / Linux 的「打开方式」）。`args` 含程序自身那一项。
/// 相对路径按 `cwd` 算：参数可能来自第二个进程，它的当前目录与本进程不同。
/// 不存在的直接略过 —— 开关类参数（`--flag`）也由此滤掉。
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn files_in_args(args: impl IntoIterator<Item = String>, cwd: &Path) -> Vec<PathBuf> {
    args.into_iter()
        .skip(1)
        .map(|a| cwd.join(a))
        .filter(|p| p.is_file())
        .collect()
}

/// 系统要求打开的一篇文档，已翻译成前端能用的坐标。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum OpenTarget {
    /// 落在已挂载的工程内：按正常路径打开即可。
    #[serde(rename_all = "camelCase")]
    Mounted { project_id: String, rel: String },
    /// 不在任何工程内：`project_id` 是临时根的 id，`rel` 只有文件名。
    /// `dir` 只用于展示「你在临时看哪个目录」，前端拿到它也做不了别的。
    #[serde(rename_all = "camelCase")]
    External {
        project_id: String,
        rel: String,
        dir: String,
    },
}

fn new_id() -> String {
    format!("ext_{}", &uuid::Uuid::new_v4().simple().to_string()[..8])
}

/// 把 `abs` 落到 `roots` 里最深的那个根上，返回 `(id, rel)`。挂载点自身不算文档。
pub fn locate<'a>(
    roots: impl IntoIterator<Item = (&'a str, &'a Path)>,
    abs: &Path,
) -> Option<(String, String)> {
    let mut best: Option<(usize, String, String)> = None;
    for (id, root) in roots {
        let Ok(root) = dunce::canonicalize(root) else {
            continue;
        };
        let Ok(rel) = abs.strip_prefix(&root) else {
            continue;
        };
        let rel: Vec<String> = rel
            .components()
            .filter_map(|c| match c {
                Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
                _ => None,
            })
            .collect();
        if rel.is_empty() {
            continue;
        }
        let depth = root.as_os_str().len();
        if best.as_ref().is_none_or(|(d, _, _)| depth > *d) {
            best = Some((depth, id.to_string(), rel.join("/")));
        }
    }
    best.map(|(_, id, rel)| (id, rel))
}

/// 翻译一条系统送来的路径。`mounted` 是已挂载工程的 `(id, root)`，
/// `externals` 是临时根表，同一目录只登记一次 —— 连续打开同一目录下的几篇文档共用一个根。
pub fn classify(
    mounted: &[(String, PathBuf)],
    externals: &mut HashMap<String, PathBuf>,
    path: &Path,
) -> Result<OpenTarget> {
    let abs = dunce::canonicalize(path).map_err(|_| {
        crate::error::Error::msg(crate::l10n!(
            "File not found: {}" | "文件不存在：{}",
            path.display()
        ))
    })?;
    if !abs.is_file() {
        crate::bail!("Not a file: {}" | "不是文件：{}", path.display());
    }
    if let Some((project_id, rel)) = locate(
        mounted.iter().map(|(id, p)| (id.as_str(), p.as_path())),
        &abs,
    ) {
        return Ok(OpenTarget::Mounted { project_id, rel });
    }

    let Some(dir) = abs.parent() else {
        crate::bail!(
            "Could not determine the folder of {}" | "无法确定所在目录：{}",
            path.display()
        );
    };
    let Some(name) = abs.file_name() else {
        crate::bail!(
            "Could not determine the file name of {}" | "无法确定文件名：{}",
            path.display()
        );
    };
    let id = match externals.iter().find(|(_, d)| d.as_path() == dir) {
        Some((id, _)) => id.clone(),
        None => {
            let id = new_id();
            externals.insert(id.clone(), dir.to_path_buf());
            id
        }
    };
    Ok(OpenTarget::External {
        project_id: id,
        rel: name.to_string_lossy().into_owned(),
        dir: dir.to_string_lossy().into_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn tmpdir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("readout-opened-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        dunce::canonicalize(d).unwrap()
    }

    #[test]
    fn mounted_file_maps_to_project() {
        let base = tmpdir("mounted");
        fs::create_dir_all(base.join("proj/docs")).unwrap();
        fs::write(base.join("proj/docs/a.md"), "# a").unwrap();
        let mounted = vec![("p1".to_string(), base.join("proj"))];
        let mut ext = HashMap::new();
        let t = classify(&mounted, &mut ext, &base.join("proj/docs/a.md")).unwrap();
        assert_eq!(
            t,
            OpenTarget::Mounted {
                project_id: "p1".into(),
                rel: "docs/a.md".into()
            }
        );
        assert!(ext.is_empty(), "已挂载的文件不该登记临时根");
    }

    #[test]
    fn stray_file_gets_transient_root_shared_per_dir() {
        let base = tmpdir("stray");
        fs::create_dir_all(base.join("loose")).unwrap();
        fs::write(base.join("loose/x.md"), "").unwrap();
        fs::write(base.join("loose/y.md"), "").unwrap();
        let mut ext = HashMap::new();
        let x = classify(&[], &mut ext, &base.join("loose/x.md")).unwrap();
        let y = classify(&[], &mut ext, &base.join("loose/y.md")).unwrap();
        let (
            OpenTarget::External {
                project_id: ix,
                rel: rx,
                dir,
            },
            OpenTarget::External {
                project_id: iy,
                rel: ry,
                ..
            },
        ) = (x, y)
        else {
            panic!("应当是临时根");
        };
        assert_eq!(ix, iy, "同目录共用一个临时根");
        assert_eq!((rx.as_str(), ry.as_str()), ("x.md", "y.md"));
        assert_eq!(dir, base.join("loose").to_string_lossy());
        assert_eq!(ext.len(), 1);
        // 临时根同样受边界约束：文件名之外的路径过不了校验
        let root = ext.values().next().unwrap();
        assert!(crate::scan::resolve_in_root(root, "x.md").is_ok());
        assert!(crate::scan::resolve_in_root(root, "../x.md").is_err());
    }

    #[test]
    fn rejects_missing_and_directories() {
        let base = tmpdir("bad");
        let mut ext = HashMap::new();
        assert!(classify(&[], &mut ext, &base.join("nope.md")).is_err());
        assert!(classify(&[], &mut ext, &base).is_err());
        assert!(ext.is_empty());
    }

    #[test]
    fn args_keep_existing_files_only() {
        let base = tmpdir("args");
        fs::write(base.join("a.md"), "").unwrap();
        let args = ["readout", "a.md", "--flag", "gone.md"].map(String::from);
        assert_eq!(files_in_args(args, &base), vec![base.join("a.md")]);
    }
}
