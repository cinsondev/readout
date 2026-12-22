//! 「在编辑器中打开」。
//!
//! 读文档时发现写错了要能立刻去改 —— 这是阅读闭环的最后一跳，
//! 只有「在访达中显示」等于让用户自己再找一遍。
//!
//! 难点在 macOS：从 Finder / Dock 启动的 GUI 应用只有一个极简的 PATH，
//! `code` 这类 shell 里随手可用的命令在这里根本找不到。所以命令名先在常见的
//! 安装目录里找一遍，实在找不到再退回 `open -a <App>`（丢掉行号，但至少能开）。

use std::path::{Path, PathBuf};
use std::process::Command;

use crate::error::{Error, Result};

/// 命令名 → macOS 应用名。`open -a` 兜底时用。
#[cfg(target_os = "macos")]
const MAC_APPS: &[(&str, &str)] = &[
    ("code", "Visual Studio Code"),
    ("code-insiders", "Visual Studio Code - Insiders"),
    ("codium", "VSCodium"),
    ("cursor", "Cursor"),
    ("windsurf", "Windsurf"),
    ("zed", "Zed"),
    ("subl", "Sublime Text"),
    ("typora", "Typora"),
    ("obsidian", "Obsidian"),
];

/// 在 PATH 之外额外搜索的目录。Homebrew、VS Code 的 shell command 等都装在这些地方。
fn extra_bin_dirs() -> Vec<PathBuf> {
    let mut v = vec![
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/opt/local/bin"),
    ];
    if let Some(home) = std::env::var_os("HOME") {
        let home = PathBuf::from(home);
        v.push(home.join(".local/bin"));
        v.push(home.join("bin"));
        v.push(home.join(".cargo/bin"));
    }
    v
}

/// 找到可执行文件。带路径分隔符的直接用；纯命令名先查 PATH，再查额外目录。
fn locate(cmd: &str) -> Option<PathBuf> {
    let pathext = cfg!(windows)
        .then(|| std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into()));
    let names = candidates(cmd, pathext.as_deref());
    if Path::new(cmd).components().count() > 1 {
        return names.into_iter().map(PathBuf::from).find(|p| p.is_file());
    }
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    dirs.extend(extra_bin_dirs());
    dirs.into_iter()
        .flat_map(|d| names.iter().map(move |n| d.join(n)).collect::<Vec<_>>())
        .find(|p| p.is_file())
}

/// 命令名在磁盘上可能的文件名。Windows 上（`pathext` 有值）没写扩展名时只试 PATHEXT 里的几种，
/// 不试原名：VS Code 的 bin 目录里 `code` 是给 Git Bash 用的 shell 脚本，旁边的 `code.cmd` 才跑得起来。
fn candidates(cmd: &str, pathext: Option<&str>) -> Vec<String> {
    let Some(exts) = pathext else {
        return vec![cmd.to_string()];
    };
    let exts: Vec<&str> = exts.split(';').filter(|e| !e.is_empty()).collect();
    let lower = cmd.to_ascii_lowercase();
    if exts
        .iter()
        .any(|e| lower.ends_with(&e.to_ascii_lowercase()))
    {
        return vec![cmd.to_string()];
    }
    exts.iter()
        .map(|e| format!("{cmd}{}", e.to_ascii_lowercase()))
        .collect()
}

/// 用来认编辑器的名字：去掉目录与 Windows 的可执行扩展名，`C:\\…\\Code.exe` 也认得出是 code。
fn editor_key(cmd: &str) -> String {
    let name = cmd.rsplit(['/', '\\']).next().unwrap_or(cmd);
    let lower = name.to_ascii_lowercase();
    for ext in [".exe", ".cmd", ".bat"] {
        if let Some(stem) = lower.strip_suffix(ext) {
            return stem.to_string();
        }
    }
    name.to_string()
}

/// 不同编辑器「跳到某行」的参数写法。
fn args_for(cmd: &str, file: &Path, line: Option<usize>) -> Vec<String> {
    let f = file.to_string_lossy().into_owned();
    match (editor_key(cmd).as_str(), line) {
        ("code" | "code-insiders" | "codium" | "cursor" | "windsurf", Some(l)) => {
            vec!["-g".into(), format!("{f}:{l}")]
        }
        ("zed" | "subl", Some(l)) => vec![format!("{f}:{l}")],
        _ => vec![f],
    }
}

/// 打开文件。`editor` 为空时交给系统默认应用（由调用方处理，这里直接报错让它兜底）。
pub fn open(editor: &str, file: &Path, line: Option<usize>) -> Result<()> {
    let editor = editor.trim();
    if editor.is_empty() {
        return Err(Error::msg(crate::l10n!(
            "No editor is set" | "未设置编辑器"
        )));
    }
    if let Some(bin) = locate(editor) {
        let mut command = Command::new(bin);
        // `.cmd` 经 cmd.exe 执行，不加这个标志会闪出一个黑色控制台窗口
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        return command
            .args(args_for(editor, file, line))
            .spawn()
            .map(|_| ())
            .map_err(|e| {
                Error::msg(crate::l10n!(
                    "Could not start the editor: {e}" | "启动编辑器失败：{e}"
                ))
            });
    }

    #[cfg(target_os = "macos")]
    {
        let base = Path::new(editor)
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        let app = MAC_APPS
            .iter()
            .find(|(c, _)| *c == base)
            .map(|(_, a)| a.to_string())
            .unwrap_or(base);
        return Command::new("open")
            .arg("-a")
            .arg(&app)
            .arg(file)
            .status()
            .map_err(|e| {
                Error::msg(crate::l10n!(
                    "Could not open the editor: {e}" | "无法打开编辑器：{e}"
                ))
            })
            .and_then(|st| {
                if st.success() {
                    Ok(())
                } else {
                    Err(Error::msg(crate::l10n!(
                        "Editor “{editor}” not found. Check the command name in Settings"
                            | "找不到编辑器「{editor}」，请在设置里检查命令名"
                    )))
                }
            });
    }

    #[allow(unreachable_code)]
    Err(Error::msg(crate::l10n!(
        "Editor command “{editor}” not found. Check the command name in Settings"
            | "找不到编辑器命令「{editor}」，请在设置里检查命令名"
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn line_args_follow_each_editor_convention() {
        let f = Path::new("/tmp/a.md");
        assert_eq!(args_for("code", f, Some(12)), vec!["-g", "/tmp/a.md:12"]);
        assert_eq!(
            args_for("/opt/homebrew/bin/cursor", f, Some(3)),
            vec!["-g", "/tmp/a.md:3"]
        );
        assert_eq!(args_for("zed", f, Some(7)), vec!["/tmp/a.md:7"]);
        assert_eq!(args_for("subl", f, None), vec!["/tmp/a.md"]);
        assert_eq!(args_for("whatever", f, Some(9)), vec!["/tmp/a.md"]);
    }

    #[test]
    fn windows_names_resolve_through_pathext() {
        assert_eq!(candidates("code", None), vec!["code"]);
        assert_eq!(
            candidates("code", Some(".EXE;.CMD")),
            vec!["code.exe", "code.cmd"]
        );
        assert_eq!(candidates("Code.exe", Some(".EXE;.CMD")), vec!["Code.exe"]);
        let f = Path::new("a.md");
        assert_eq!(
            args_for(r"C:\Apps\Code.exe", f, Some(2)),
            vec!["-g", "a.md:2"]
        );
    }

    #[test]
    fn empty_editor_is_rejected() {
        assert!(open("  ", Path::new("/tmp/a.md"), None).is_err());
    }
}
