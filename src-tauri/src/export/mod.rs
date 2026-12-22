//! 导出 PDF：开一个不显示的窗口，只渲染这一篇，再交给各平台 webview 的原生接口直接写文件。
//!
//! 为什么不是 `window.print()`：它要过系统打印框，而且打的是主窗口 —— 正文在内层滚动容器里、
//! 主题跟着用户当前的明暗走，mermaid 的颜色在渲染时就写死在 SVG 里，CSS 改不回亮色；
//! macOS 上它还是一次异步调用，打印框何时关掉前端无从得知，没法临时改了再改回来。
//! 单独一个打印窗口就没有这些牵扯：固定亮色、长代码块全展开、链接转纯文本，都只发生在那份 DOM 里，
//! 主窗口的阅读现场一点不动。
//!
//! 为什么不在前端或 Rust 里自己排版：正文的渲染规则（shiki、mermaid、表格折行、front matter 卡片）
//! 只有一套，再写一套迟早分叉；截图拼 PDF 则文字不能选、分页会把字切成两半。
//!
//! 流程：`export_pdf` 命令选好保存位置 → 建窗口（`initialization_script` 塞进要渲染哪篇）→
//! 前端渲染完、图都画好后调 `print_ready` → 这边调平台接口写临时文件 → 盖页码（`pdf.rs`）→ 原子落盘。
//! 平台接口各在一个子模块里，签名一致：阻塞到文件写完为止。

mod pdf;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod win;

#[cfg(target_os = "linux")]
use linux as native;
#[cfg(target_os = "macos")]
use macos as native;
#[cfg(windows)]
use win as native;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::error::{Error, Result};

/// 纸张与页边距，单位 pt。三个平台的实现都从这里取，出来的版心一致。
pub struct Layout {
    pub width: f64,
    pub height: f64,
    pub top: f64,
    pub bottom: f64,
    pub side: f64,
}

/// A4。下边距比上边距大一些：页码画在那片空白里（见 `pdf::BASELINE`）。
pub const LAYOUT: Layout = Layout {
    width: 595.28,
    height: 841.89,
    top: 50.0,
    bottom: 58.0,
    side: 52.0,
};

/// 等前端渲染完的上限。mermaid 图多、图片在网络上时会慢，但不该让人无限等。
const RENDER_TIMEOUT: Duration = Duration::from_secs(45);
/// 催前端检查一次「渲染稳了没有」的间隔，见 `export` 里等待的那段。
const POLL: Duration = Duration::from_millis(150);
/// 等平台接口写完文件的上限。
pub(crate) const PRINT_TIMEOUT: Duration = Duration::from_secs(60);
/// 打印窗口的标签前缀。前端据此（以及 initialization_script 塞进来的数据）认出自己是打印页。
const LABEL_PREFIX: &str = "print-";

/// 交给打印窗口的那一篇。只有 `(projectId, rel)` 这类坐标，绝对路径不进 webview。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintSpec {
    pub project_id: String,
    pub rel: String,
    /// rel 是记忆的 key
    pub memory: bool,
    /// 记忆没有正文里的 H1，标题与描述由调用方带进来，排在正文前面
    pub title: String,
    pub description: Option<String>,
}

/// 导出的进程内状态：同一时刻只做一份，渲染就绪的信号按窗口标签投递。
#[derive(Default)]
pub struct Exports {
    busy: AtomicBool,
    seq: AtomicU64,
    ready: Mutex<HashMap<String, Sender<std::result::Result<(), String>>>>,
    /// 最近一次导出的文件。「显示文件」只认它，前端不必（也不能）传路径进来。
    last: Mutex<Option<PathBuf>>,
}

impl Exports {
    /// 占住「正在导出」。返回的守卫析构时释放，中途出错也不会卡死在忙碌状态。
    pub fn begin(&self) -> Result<BusyGuard<'_>> {
        if self.busy.swap(true, Ordering::SeqCst) {
            crate::bail!("Another export is in progress. Please wait" | "正在导出另一篇，请稍候");
        }
        Ok(BusyGuard(&self.busy))
    }

    pub fn last(&self) -> Option<PathBuf> {
        self.last.lock().clone()
    }

    /// 打印窗口报告渲染结果。不认识的标签（超时后才来的迟到信号）直接忽略。
    pub fn ready(&self, label: &str, error: Option<String>) {
        if let Some(tx) = self.ready.lock().remove(label) {
            let _ = tx.send(error.map_or(Ok(()), Err));
        }
    }
}

pub struct BusyGuard<'a>(&'a AtomicBool);

impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// 窗口与登记项的收尾：无论成功、失败还是超时，打印窗口都要关掉，不能留一个看不见的 webview。
struct Cleanup<'a> {
    exports: &'a Exports,
    label: String,
    window: Option<WebviewWindow>,
}

impl Drop for Cleanup<'_> {
    fn drop(&mut self) {
        self.exports.ready.lock().remove(&self.label);
        if let Some(w) = self.window.take() {
            let _ = w.destroy();
        }
    }
}

/// 渲染 spec 指向的那篇并写成 out。阻塞到文件落盘为止，调用方须在非主线程上。
pub fn export(app: &AppHandle, exports: &Exports, spec: &PrintSpec, out: &Path) -> Result<()> {
    let label = format!(
        "{LABEL_PREFIX}{}",
        exports.seq.fetch_add(1, Ordering::SeqCst)
    );
    let (tx, rx) = mpsc::channel();
    exports.ready.lock().insert(label.clone(), tx);
    let mut cleanup = Cleanup {
        exports,
        label: label.clone(),
        window: None,
    };

    let script = format!(
        "window.__READOUT_PRINT__ = {};",
        serde_json::to_string(spec)?
    );
    // 窗口尺寸取纸张大小（96dpi 下的 A4）：打印前的版面宽度与纸面接近，表格列宽、mermaid 的布局不至于在分页时大变
    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title("Readout Export")
        .inner_size(LAYOUT.width * 96.0 / 72.0, LAYOUT.height * 96.0 / 72.0)
        .visible(false)
        .focused(false)
        .skip_taskbar(true)
        .initialization_script(&script)
        .build()?;
    cleanup.window = Some(window.clone());

    // 「渲染稳了没有」由这边定时去问，而不是让页面自己 setTimeout 轮询：
    // 隐藏窗口里的页面会被节流 —— WebKit 几秒后把定时器拉到 1 秒一次、再往后干脆不触发，
    // WebView2 也把隐藏页面的定时器压到 1 秒一次。导出因此只在一两秒内画完的文档上成功，
    // 等网络图片、一串 mermaid 的就一直等到超时。从外部注入脚本不受定时器节流影响。
    let deadline = Instant::now() + RENDER_TIMEOUT;
    loop {
        match rx.recv_timeout(POLL) {
            Ok(Ok(())) => break,
            Ok(Err(msg)) => return Err(Error::msg(msg)),
            Err(mpsc::RecvTimeoutError::Timeout) if Instant::now() < deadline => {
                // 页面还没加载到挂上这个函数时 `?.` 什么都不做；eval 失败（窗口没了）下一轮会超时收场
                let _ = window.eval("window.__readoutPrintTick?.()");
            }
            Err(_) => crate::bail!(
                "Export failed: rendering the document took too long" | "文档渲染超时，未能导出"
            ),
        }
    }

    let tmp = std::env::temp_dir().join(format!("readout-{}-{label}.pdf", std::process::id()));
    let printed = native::print_to_pdf(&window, &tmp, &LAYOUT);
    // 先关窗口再做后面的文件活：webview 占着的内存早点还回去
    drop(cleanup);
    let raw = printed.and_then(|_| std::fs::read(&tmp).map_err(Error::from));
    let _ = std::fs::remove_file(&tmp);
    let raw = raw?;
    if raw.is_empty() {
        crate::bail!("Export failed: the generated PDF is empty" | "导出失败：生成的 PDF 是空的");
    }
    let stamped = pdf::stamp_page_numbers(&raw)?;
    write_atomic(out, &stamped)?;
    *exports.last.lock() = Some(out.to_path_buf());
    Ok(())
}

/// 写同目录的临时文件再改名：覆盖已有文件时，中途失败不会留下半份 PDF。
fn write_atomic(out: &Path, bytes: &[u8]) -> Result<()> {
    let name = out
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "export.pdf".into());
    let tmp = out.with_file_name(format!(".{name}.readout-tmp"));
    std::fs::write(&tmp, bytes)?;
    if let Err(e) = std::fs::rename(&tmp, out) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.into());
    }
    Ok(())
}

/// 保存框里预填的文件名：文档标题去掉文件系统不认的字符。
pub fn default_file_name(title: &str) -> String {
    let cleaned: String = title
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => ' ',
            c if c.is_control() => ' ',
            c => c,
        })
        .collect();
    // Windows 不认结尾的点与空格；开头的点在 macOS / Linux 上会变成隐藏文件
    let trimmed = cleaned.trim().trim_matches('.').trim();
    let base: String = trimmed.split_whitespace().collect::<Vec<_>>().join(" ");
    // 文件名长度上限按 255 字节算，中文一个字 3 字节，留出 `.pdf` 与余量
    let mut name = String::new();
    for c in base.chars() {
        if name.len() + c.len_utf8() > 200 {
            break;
        }
        name.push(c);
    }
    if name.is_empty() {
        name = crate::l10n!("Untitled" | "未命名");
    }
    format!("{name}.pdf")
}

/// 保存框里用户自己敲的文件名可能没带扩展名。
pub fn with_pdf_ext(path: PathBuf) -> PathBuf {
    let is_pdf = path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("pdf"));
    if is_pdf {
        path
    } else {
        let mut s = path.into_os_string();
        s.push(".pdf");
        PathBuf::from(s)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_name_strips_reserved_chars() {
        assert_eq!(default_file_name("部署: A/B 方案?"), "部署 A B 方案.pdf");
        assert_eq!(default_file_name("  .隐藏.  "), "隐藏.pdf");
        assert_eq!(default_file_name("///"), "Untitled.pdf");
        assert_eq!(default_file_name(""), "Untitled.pdf");
    }

    #[test]
    fn file_name_is_capped_on_char_boundary() {
        let long = "设计".repeat(200);
        let name = default_file_name(&long);
        assert!(name.len() <= 204);
        assert!(name.ends_with(".pdf"));
    }

    #[test]
    fn adds_pdf_extension_once() {
        assert_eq!(with_pdf_ext("/a/b".into()), PathBuf::from("/a/b.pdf"));
        assert_eq!(with_pdf_ext("/a/b.PDF".into()), PathBuf::from("/a/b.PDF"));
        assert_eq!(with_pdf_ext("/a/v1.2".into()), PathBuf::from("/a/v1.2.pdf"));
    }

    #[test]
    fn busy_guard_releases() {
        let ex = Exports::default();
        {
            let _g = ex.begin().unwrap();
            assert!(ex.begin().is_err());
        }
        assert!(ex.begin().is_ok());
    }

    #[test]
    fn ready_ignores_unknown_labels() {
        let ex = Exports::default();
        ex.ready("print-404", None);
        let (tx, rx) = mpsc::channel();
        ex.ready.lock().insert("print-1".into(), tx);
        ex.ready("print-1", Some("坏了".into()));
        assert_eq!(rx.recv().unwrap(), Err("坏了".into()));
        // 一次性：第二次同标签的信号不再投递
        assert!(ex.ready.lock().is_empty());
    }
}
