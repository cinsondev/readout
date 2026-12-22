//! 统一错误类型。所有 `#[tauri::command]` 都返回 `Result<T, Error>`，
//! Error 序列化成一个字符串给前端 —— 前端 catch 到的就是可直接展示的文案（已按界面语言选好）。
use serde::{Serialize, Serializer};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Msg(String),
    #[error("{}", crate::l10n!("File I/O failed: {0}" | "文件读写失败：{0}", .0))]
    Io(#[from] std::io::Error),
    #[error("{}", crate::l10n!("Could not parse the configuration: {0}" | "配置解析失败：{0}", .0))]
    Json(#[from] serde_json::Error),
    #[error("{0}")]
    Tauri(#[from] tauri::Error),
}

impl Error {
    pub fn msg(s: impl Into<String>) -> Self {
        Error::Msg(s.into())
    }
}

/// 序列化成裸字符串而不是 `{"Msg": "..."}`，
/// 这样前端 `catch (e)` 里的 e 直接就是文案，不用再解一层。
impl Serialize for Error {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

/// `bail!("路径不存在：{}", p)` —— 少写一层 `return Err(Error::msg(format!(...)))`。
#[macro_export]
macro_rules! bail {
    // 给用户看的一律用这一支：`bail!("Not a file: {}" | "不是文件：{}", p)`，见 i18n.rs
    ($en:literal | $zh:literal $($arg:tt)*) => {
        return Err($crate::error::Error::Msg($crate::l10n!($en | $zh $($arg)*)))
    };
    ($($arg:tt)*) => {
        return Err($crate::error::Error::Msg(format!($($arg)*)))
    };
}
