//! Windows：WebView2 的 `PrintToPdf`。官方的静默导出接口，纸张、边距、背景都能直接设，
//! 页眉页脚关掉（它的页脚是日期 + URL + 页码一整套，页码由 `pdf.rs` 另外盖）。

use std::path::Path;
use std::sync::mpsc;

use tauri::WebviewWindow;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Environment6, ICoreWebView2_7, COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT,
};
use webview2_com::PrintToPdfCompletedHandler;
use windows::core::{Interface, HSTRING};

use super::{Layout, PRINT_TIMEOUT};
use crate::error::{Error, Result};

/// WebView2 的打印设置以英寸为单位。
fn inch(pt: f64) -> f64 {
    pt / 72.0
}

pub fn print_to_pdf(window: &WebviewWindow, out: &Path, layout: &Layout) -> Result<()> {
    let (tx, rx) = mpsc::channel::<std::result::Result<(), String>>();
    let path = HSTRING::from(out.as_os_str());
    let (width, height) = (inch(layout.width), inch(layout.height));
    let (top, bottom, side) = (inch(layout.top), inch(layout.bottom), inch(layout.side));
    window.with_webview(move |wv| {
        let fail = tx.clone();
        let started = (|| -> windows::core::Result<()> {
            // SAFETY: COM 调用；controller / environment 由 Tauri 持有，在主线程上使用
            unsafe {
                let core = wv.controller().CoreWebView2()?;
                let core: ICoreWebView2_7 = core.cast()?;
                let env: ICoreWebView2Environment6 = wv.environment().cast()?;
                let settings = env.CreatePrintSettings()?;
                settings.SetOrientation(COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT)?;
                settings.SetPageWidth(width)?;
                settings.SetPageHeight(height)?;
                settings.SetMarginTop(top)?;
                settings.SetMarginBottom(bottom)?;
                settings.SetMarginLeft(side)?;
                settings.SetMarginRight(side)?;
                settings.SetScaleFactor(1.0)?;
                // 高亮、代码块底色、表头底色都靠背景，关了就只剩字
                settings.SetShouldPrintBackgrounds(true)?;
                settings.SetShouldPrintHeaderAndFooter(false)?;
                let done = tx.clone();
                core.PrintToPdf(
                    &path,
                    &settings,
                    &PrintToPdfCompletedHandler::create(Box::new(move |hr, ok| {
                        let _ = done.send(match (hr, ok) {
                            (Ok(()), true) => Ok(()),
                            (Err(e), _) => {
                                Err(crate::l10n!("Export failed: {e}" | "导出失败：{e}"))
                            }
                            (Ok(()), false) => Err(crate::l10n!(
                                "Export failed: WebView2 did not write a file"
                                    | "导出失败：WebView2 没有写出文件"
                            )),
                        });
                        Ok(())
                    })),
                )?;
            }
            Ok(())
        })();
        if let Err(e) = started {
            let _ = fail.send(Err(crate::l10n!("Export failed: {e}" | "导出失败：{e}")));
        }
    })?;

    match rx.recv_timeout(PRINT_TIMEOUT) {
        Ok(r) => r.map_err(Error::msg),
        Err(_) => Err(Error::msg(crate::l10n!(
            "Export timed out: WebView2 did not respond" | "导出超时：WebView2 没有响应"
        ))),
    }
}
