//! macOS：WKWebView 的打印操作，设成「存为文件」、不弹任何面板。
//!
//! 没用 `createPDF(configuration:)`：它出的是一整张不分页的长页，当文档读还行，当 PDF 交出去不行。
//! 打印操作才会按纸张分页、在合适处断行。
//!
//! 两个坑：
//!   * 必须走 `runOperationModalForWindow`，同步的 `runOperation` 对 WKWebView 会出空白页 ——
//!     它的内容画在另一个进程里，打印要等那边异步回传，同步跑等不到。完成与否靠代理回调告知。
//!   * 打印视图的 frame 要显式设成 webview 的大小，否则也可能是空白页（WebKit 的已知问题）。

use std::cell::RefCell;
use std::ffi::c_void;
use std::path::Path;
use std::sync::mpsc::{self, Sender};

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, NSObject};
use objc2::{define_class, msg_send, sel, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSPrintInfo, NSPrintJobSavingURL, NSPrintOperation, NSPrintSaveJob, NSPrintingPaginationMode,
    NSWindow,
};
use objc2_foundation::{NSCopying, NSSize, NSString, NSURL};
use objc2_web_kit::WKWebView;
use tauri::WebviewWindow;

use super::{Layout, PRINT_TIMEOUT};
use crate::error::{Error, Result};

pub struct Ivars {
    done: RefCell<Option<Sender<bool>>>,
}

define_class!(
    // 打印完成的回调目标。AppKit 只认「对象 + 选择子」这种老式回调，没有 block 版本
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Ivars]
    pub struct ReadoutPrintDelegate;

    impl ReadoutPrintDelegate {
        #[unsafe(method(printOperationDidRun:success:contextInfo:))]
        fn did_run(&self, _op: &NSPrintOperation, success: Bool, _ctx: *mut c_void) {
            if let Some(tx) = self.ivars().done.borrow_mut().take() {
                let _ = tx.send(success.as_bool());
            }
        }
    }
);

impl ReadoutPrintDelegate {
    fn new(mtm: MainThreadMarker, done: Sender<bool>) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(Ivars {
            done: RefCell::new(Some(done)),
        });
        unsafe { msg_send![super(this), init] }
    }
}

thread_local! {
    // AppKit 不持有代理，得有人替它活到回调那一刻。同一时刻只有一份导出，留最近一个即可
    static DELEGATE: RefCell<Option<Retained<ReadoutPrintDelegate>>> = const { RefCell::new(None) };
}

pub fn print_to_pdf(window: &WebviewWindow, out: &Path, layout: &Layout) -> Result<()> {
    let (tx, rx) = mpsc::channel::<std::result::Result<bool, String>>();
    let path = out.to_string_lossy().into_owned();
    let (width, height) = (layout.width, layout.height);
    let (top, bottom, side) = (layout.top, layout.bottom, layout.side);
    let started = tx.clone();
    window.with_webview(move |wv| {
        // with_webview 的闭包在主线程上执行
        let Some(mtm) = MainThreadMarker::new() else {
            let _ = started.send(Err(crate::l10n!(
                "Printing must start on the main thread" | "打印必须在主线程发起"
            )));
            return;
        };
        // SAFETY: Tauri 在 macOS 上给的就是 WKWebView 与它所在的 NSWindow，生命周期由窗口持有
        let webview: &WKWebView = unsafe { &*(wv.inner() as *const WKWebView) };
        let ns_window: &NSWindow = unsafe { &*(wv.ns_window() as *const NSWindow) };

        // 新建一份而不是改 sharedPrintInfo：那是全应用共享的，改了会影响以后的任何打印
        let info = NSPrintInfo::sharedPrintInfo().copy();
        info.setPaperSize(NSSize::new(width, height));
        info.setTopMargin(top);
        info.setBottomMargin(bottom);
        info.setLeftMargin(side);
        info.setRightMargin(side);
        // 横向按纸宽缩放（宽表、宽图不会被切到第二页去），纵向自动分页
        info.setHorizontalPagination(NSPrintingPaginationMode::Fit);
        info.setVerticalPagination(NSPrintingPaginationMode::Automatic);
        info.setHorizontallyCentered(false);
        info.setVerticallyCentered(false);
        unsafe {
            info.setJobDisposition(NSPrintSaveJob);
            let url = NSURL::fileURLWithPath(&NSString::from_str(&path));
            let url: &AnyObject = &url;
            info.dictionary().insert(NSPrintJobSavingURL, url);
        }

        let op: Retained<NSPrintOperation> = unsafe { webview.printOperationWithPrintInfo(&info) };
        op.setShowsPrintPanel(false);
        op.setShowsProgressPanel(false);
        if let Some(view) = op.view() {
            view.setFrame(webview.frame());
        }
        let done = started.clone();
        let (dtx, drx) = mpsc::channel::<bool>();
        let delegate = ReadoutPrintDelegate::new(mtm, dtx);
        // 回调在主线程，命令线程在等的是 tx；中间转一手，把 bool 变成统一的结果
        std::thread::spawn(move || {
            let ok = drx.recv_timeout(PRINT_TIMEOUT).unwrap_or(false);
            let _ = done.send(Ok(ok));
        });
        unsafe {
            op.runOperationModalForWindow_delegate_didRunSelector_contextInfo(
                ns_window,
                Some(&delegate),
                Some(sel!(printOperationDidRun:success:contextInfo:)),
                std::ptr::null_mut(),
            );
        }
        DELEGATE.with(|d| *d.borrow_mut() = Some(delegate));
    })?;
    drop(tx);

    match rx.recv_timeout(PRINT_TIMEOUT) {
        Ok(Ok(true)) => Ok(()),
        Ok(Ok(false)) => Err(Error::msg(crate::l10n!(
            "Export failed: the system print job did not finish" | "导出失败：系统打印没有完成"
        ))),
        Ok(Err(msg)) => Err(Error::msg(msg)),
        Err(_) => Err(Error::msg(crate::l10n!(
            "Export timed out: the system print job did not respond" | "导出超时：系统打印没有响应"
        ))),
    }
}
