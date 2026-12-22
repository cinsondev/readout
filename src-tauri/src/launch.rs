//! 文档里链到的非 markdown 文件，哪些可以直接交给系统默认应用打开。
//!
//! 挂载的可能是刚 clone 下来的陌生仓库，而「用默认应用打开」对脚本和程序来说就是**执行**：
//! 一条 `[安装说明](./setup.command)` 点下去就跑起来了，git 拉下来的文件也没有隔离标记可拦。
//! 路径校验管不到这件事 —— 文件确实在工程里。
//!
//! 用白名单而不是黑名单：各平台「双击即执行」的扩展名列不全（Windows 上连 `.js`、`.py` 都可能是），
//! 漏一个就是一个洞；白名单漏了，代价只是多点一下。

use std::path::Path;

/// 默认应用只会「看」它们的类型。刻意不收：源代码（见上）、没有扩展名的文件（macOS 上带执行位的会进终端）、
/// 能带宏的旧版 Office 格式、磁盘映像与安装包。
const VIEWABLE: &[&str] = &[
    // 文档与数据
    "pdf", "txt", "log", "csv", "tsv", "json", "yaml", "yml", "toml", "xml", "html", "htm", "rtf",
    "docx", "xlsx", "pptx", "epub", "md", "markdown", "mdx", // 图片
    "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif", "heic", "tif", "tiff",
    // 音视频
    "mp3", "wav", "m4a", "flac", "ogg", "mp4", "mov", "webm",
    "mkv", // 压缩包：只是解开，不执行
    "zip", "gz", "tar", "7z",
];

/// 能否直接打开。`target` 必须是 canonicalize 过的路径：
/// 否则一个叫 `手册.pdf`、实际指向脚本的软链就混过去了。
/// 目录一律不算 —— macOS 的 `.app` 就是目录。
pub fn is_viewable(target: &Path) -> bool {
    target.is_file()
        && target
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| VIEWABLE.contains(&e.to_ascii_lowercase().as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn only_viewable_files_open_directly() {
        let root = std::env::temp_dir().join(format!("readout-launch-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(root.join("Evil.app")).unwrap();
        fs::create_dir_all(root.join("dir.pdf")).unwrap();
        for f in ["a.pdf", "b.PNG"] {
            fs::write(root.join(f), "").unwrap();
            assert!(is_viewable(&root.join(f)), "{f} 应能直接打开");
        }
        for f in [
            "setup.command",
            "x.exe",
            "x.bat",
            "x.sh",
            "x.js",
            "x.py",
            "x.pdf.lnk",
            "install",
        ] {
            fs::write(root.join(f), "").unwrap();
            assert!(!is_viewable(&root.join(f)), "{f} 不该直接打开");
        }
        assert!(!is_viewable(&root.join("Evil.app")));
        assert!(!is_viewable(&root.join("dir.pdf")));
        fs::remove_dir_all(&root).unwrap();
    }

    /// 软链改名绕不过去：`resolve_in_root` 给出的是真实路径，判断看的是真实扩展名。
    #[cfg(unix)]
    #[test]
    fn symlink_cannot_disguise_a_script() {
        let root = std::env::temp_dir().join(format!("readout-launch-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("run.command"), "").unwrap();
        std::os::unix::fs::symlink(root.join("run.command"), root.join("手册.pdf")).unwrap();
        let target = crate::scan::resolve_in_root(&root, "手册.pdf").unwrap();
        assert!(!is_viewable(&target));
        fs::remove_dir_all(&root).unwrap();
    }
}
