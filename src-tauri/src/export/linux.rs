//! Linux：WebKitGTK 的打印操作，打印机指定成 GTK 自带的「打印到文件」，不弹对话框。
//!
//! 这台虚拟打印机的名字是本地化过的（中文环境下不叫 "Print to File"），而 WebKit 按名字找打印机，
//! 写死英文名在非英文系统上会找不到、转而打到默认打印机去。所以用 GTK 自己的翻译域现查一次。

use std::path::Path;
use std::sync::mpsc;

use gtk::glib;
use gtk::{PageSetup, PaperSize, PrintSettings, Unit};
use tauri::WebviewWindow;
use webkit2gtk::{PrintOperation, PrintOperationExt};

use super::{Layout, PRINT_TIMEOUT};
use crate::error::{Error, Result};

pub fn print_to_pdf(window: &WebviewWindow, out: &Path, layout: &Layout) -> Result<()> {
    let (tx, rx) = mpsc::channel::<std::result::Result<(), String>>();
    let uri = glib::filename_to_uri(out, None)
        .map_err(|e| {
            Error::msg(crate::l10n!(
                "Invalid export path: {e}" | "导出路径无效：{e}"
            ))
        })?
        .to_string();
    let (width, height) = (layout.width, layout.height);
    let (top, bottom, side) = (layout.top, layout.bottom, layout.side);
    window.with_webview(move |wv| {
        let op = PrintOperation::new(&wv.inner());

        let settings = PrintSettings::new();
        settings.set_printer(&glib::dgettext(Some("gtk30"), "Print to File"));
        settings.set("output-file-format", Some("pdf"));
        settings.set("output-uri", Some(&uri));
        op.set_print_settings(&settings);

        let setup = PageSetup::new();
        setup.set_paper_size(&PaperSize::new_custom(
            "readout",
            "A4",
            width,
            height,
            Unit::Points,
        ));
        setup.set_top_margin(top, Unit::Points);
        setup.set_bottom_margin(bottom, Unit::Points);
        setup.set_left_margin(side, Unit::Points);
        setup.set_right_margin(side, Unit::Points);
        op.set_page_setup(&setup);

        // 失败时 failed 与 finished 会先后到达；接收方只取第一条，失败信息不会被后到的「完成」盖掉
        let failed = tx.clone();
        op.connect_failed(move |_, err| {
            let _ = failed.send(Err(crate::l10n!(
                "Export failed: {err}" | "导出失败：{err}"
            )));
        });
        op.connect_finished(move |_| {
            let _ = tx.send(Ok(()));
        });
        op.print();
    })?;

    match rx.recv_timeout(PRINT_TIMEOUT) {
        Ok(r) => r.map_err(Error::msg),
        Err(_) => Err(Error::msg(crate::l10n!(
            "Export timed out: the print service did not respond" | "导出超时：打印服务没有响应"
        ))),
    }
}
