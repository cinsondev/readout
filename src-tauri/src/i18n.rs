//! 界面语言。
//!
//! Rust 侧的文案（错误信息、原生菜单、系统对话框）量不大，中英两份直接写在一处：
//! `l10n!("File not found: {rel}" | "文件不存在：{rel}")`。占位符由 `format!` 在编译期检查，
//! 漏译、参数对不上都编译不过；换成外部语言包反而要到运行时才发现。
//! 前端文案另有语言包，见 `src/i18n/`。
//!
//! 语言用全局原子量存：错误可能在任何模块、任何线程上产生，为了一句文案把语言参数一路传下去不值得。
//! 只给用户看的才走这里；`eprintln!` 日志与 `expect` 一律英文，方便贴进 issue。

use std::sync::atomic::{AtomicBool, Ordering};

/// 设置里可选的值。`system` = 跟随系统。
pub const CHOICES: &[&str] = &["system", "en", "zh-CN"];

static ZH: AtomicBool = AtomicBool::new(false);

pub fn is_zh() -> bool {
    ZH.load(Ordering::Relaxed)
}

/// 当前生效的语言标识，前端按它选语言包。
pub fn current() -> &'static str {
    if is_zh() {
        "zh-CN"
    } else {
        "en"
    }
}

/// 让设置里的选择生效。
pub fn apply(choice: &str) {
    let zh = resolve_zh(choice, sys_locale::get_locale().as_deref());
    ZH.store(zh, Ordering::Relaxed);
}

/// 只有系统首选语言是中文才用中文，其余一律英文。
/// 繁体系统也落到简体：对读者来说仍比英文近，等有人贡献繁体语言包再拆。
fn resolve_zh(choice: &str, system: Option<&str>) -> bool {
    let tag = if choice == "system" {
        system.unwrap_or("en")
    } else {
        choice
    };
    tag.split(['-', '_', '.'])
        .next()
        .is_some_and(|lang| lang.eq_ignore_ascii_case("zh"))
}

/// 按当前语言取文案，参数写法与 `format!` 相同。
#[macro_export]
macro_rules! l10n {
    ($en:literal | $zh:literal $($arg:tt)*) => {
        if $crate::i18n::is_zh() {
            format!($zh $($arg)*)
        } else {
            format!($en $($arg)*)
        }
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_choice_follows_locale_and_explicit_choice_wins() {
        assert!(resolve_zh("system", Some("zh-Hans-CN")));
        assert!(resolve_zh("system", Some("zh_CN.UTF-8")));
        assert!(!resolve_zh("system", Some("ja-JP")));
        assert!(!resolve_zh("system", None));
        assert!(resolve_zh("zh-CN", Some("en-US")));
        assert!(!resolve_zh("en", Some("zh-CN")));
    }
}
