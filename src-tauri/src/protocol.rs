//! 自定义资源协议 `readout-asset://` —— 让 markdown 里的相对图片能显示。
//!
//! 为什么不用 Tauri 内置的 asset 协议：它的 scope 在 tauri.conf.json 里**静态**声明，
//! 而 Readout 的项目路径是运行时才知道的（用户随时添加）。要么把 scope 开成 `**/*`
//! （等于放开整个文件系统），要么自己来。自己来还能顺带做项目边界校验：
//! 每次请求都必须落在某个已挂载项目（或系统「打开方式」登记的临时根）的根目录之内。
//!
//! URL 形式：macOS / Linux 是 `readout-asset://localhost/<编码后的 project_id/相对路径>`，
//! Windows 是 `http://readout-asset.localhost/<同上>` —— WebView2 不支持自定义协议，wry 把它挂在 http 下。
//! 前端一律经 Tauri 的 `convertFileSrc` 拼（`lib/path.ts` 的 `assetUrl`），它把整段连同 `/` 一起编码，
//! 所以这里先整体解码、再拆出工程 id 与相对路径。

use std::borrow::Cow;

use tauri::http::{Request, Response, StatusCode};
use tauri::{AppHandle, Manager, Runtime};

use crate::scan;
use crate::state::AppState;

/// 按扩展名给个 Content-Type。只覆盖文档里会出现的类型，
/// 认不出来的一律 application/octet-stream —— 浏览器不会拿它当脚本执行。
fn mime_of(path: &std::path::Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("svg") => "image/svg+xml",
        Some("webp") => "image/webp",
        Some("avif") => "image/avif",
        Some("bmp") => "image/bmp",
        Some("ico") => "image/x-icon",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mov") => "video/quicktime",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("pdf") => "application/pdf",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("ttf") => "font/ttf",
        Some("txt" | "log") => "text/plain; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("csv") => "text/csv; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn err(status: StatusCode, msg: &str) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(status)
        .header("content-type", "text/plain; charset=utf-8")
        .body(Cow::Owned(msg.as_bytes().to_vec()))
        .expect("building an error response cannot fail")
}

pub fn handle<R: Runtime>(
    app: &AppHandle<R>,
    request: Request<Vec<u8>>,
) -> Response<Cow<'static, [u8]>> {
    let raw = request.uri().path();
    let decoded = percent_encoding::percent_decode_str(raw).decode_utf8_lossy();

    let mut parts = decoded.trim_start_matches('/').splitn(2, '/');
    let (Some(project_id), Some(rel)) = (parts.next(), parts.next()) else {
        return err(
            StatusCode::BAD_REQUEST,
            "URL must be /<project_id>/<relative path>",
        );
    };
    if rel.is_empty() {
        return err(StatusCode::BAD_REQUEST, "empty relative path");
    }

    let state = app.state::<AppState>();
    let Some(root) = state.root_of(project_id) else {
        return err(StatusCode::NOT_FOUND, "project not found");
    };

    // 关键的边界校验：解出的绝对路径必须仍在项目根之内。
    // 挡住 `![](../../../.ssh/id_rsa)` 这类越界读取。
    let full = match scan::resolve_in_root(&root, rel) {
        Ok(p) => p,
        Err(e) => return err(StatusCode::FORBIDDEN, &e.to_string()),
    };

    match std::fs::read(&full) {
        Ok(bytes) => Response::builder()
            .status(StatusCode::OK)
            .header("content-type", mime_of(&full))
            // 本地文件，缓存交给 webview 自己判断即可；改图后要刷新，故不设长缓存
            .header("cache-control", "no-cache")
            .body(Cow::Owned(bytes))
            .expect("building a response cannot fail"),
        Err(e) => err(StatusCode::NOT_FOUND, &format!("read failed: {e}")),
    }
}
