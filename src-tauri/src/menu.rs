//! macOS 应用菜单。
//!
//! 换掉 Tauri 默认菜单只为一件事：默认菜单把 ⌘W 绑在「关闭窗口」上，
//! 而菜单快捷键先于 webview 被系统消费，前端的 keydown 根本收不到。
//! 多标签界面里 ⌘W 该关的是标签，只能在菜单这一层改；关窗口挪到 ⇧⌘W。
//! 其余条目照搬默认菜单 —— 尤其是「编辑」，少了它输入框里的 ⌘C / ⌘V 会失灵。

use tauri::menu::{
    AboutMetadata, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu, WINDOW_SUBMENU_ID,
};
use tauri::{AppHandle, Emitter, Manager, Runtime};

const CLOSE_TAB: &str = "close-tab";
const CLOSE_WINDOW: &str = "close-window";

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let pkg = app.package_info();
    let name = pkg.name.clone();
    let about = AboutMetadata {
        name: Some(name.clone()),
        version: Some(pkg.version.to_string()),
        ..Default::default()
    };

    let app_menu = Submenu::with_items(
        app,
        &name,
        true,
        &[
            &PredefinedMenuItem::about(
                app,
                Some(&crate::l10n!("About {name}" | "关于 {name}")),
                Some(about),
            )?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, Some(&crate::l10n!("Services" | "服务")))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, Some(&crate::l10n!("Hide {name}" | "隐藏 {name}")))?,
            &PredefinedMenuItem::hide_others(app, Some(&crate::l10n!("Hide Others" | "隐藏其他")))?,
            &PredefinedMenuItem::show_all(app, Some(&crate::l10n!("Show All" | "全部显示")))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, Some(&crate::l10n!("Quit {name}" | "退出 {name}")))?,
        ],
    )?;

    let file_menu = Submenu::with_items(
        app,
        &crate::l10n!("File" | "文件"),
        true,
        &[
            &MenuItem::with_id(
                app,
                CLOSE_TAB,
                &crate::l10n!("Close Tab" | "关闭标签页"),
                true,
                Some("CmdOrCtrl+W"),
            )?,
            &MenuItem::with_id(
                app,
                CLOSE_WINDOW,
                &crate::l10n!("Close Window" | "关闭窗口"),
                true,
                Some("CmdOrCtrl+Shift+W"),
            )?,
        ],
    )?;

    let edit_menu = Submenu::with_items(
        app,
        &crate::l10n!("Edit" | "编辑"),
        true,
        &[
            &PredefinedMenuItem::undo(app, Some(&crate::l10n!("Undo" | "撤销")))?,
            &PredefinedMenuItem::redo(app, Some(&crate::l10n!("Redo" | "重做")))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some(&crate::l10n!("Cut" | "剪切")))?,
            &PredefinedMenuItem::copy(app, Some(&crate::l10n!("Copy" | "拷贝")))?,
            &PredefinedMenuItem::paste(app, Some(&crate::l10n!("Paste" | "粘贴")))?,
            &PredefinedMenuItem::select_all(app, Some(&crate::l10n!("Select All" | "全选")))?,
        ],
    )?;

    let view_menu = Submenu::with_items(
        app,
        &crate::l10n!("View" | "显示"),
        true,
        &[&PredefinedMenuItem::fullscreen(
            app,
            Some(&crate::l10n!("Toggle Full Screen" | "切换全屏")),
        )?],
    )?;

    // 沿用 Tauri 的固定 id：它据此把这一栏登记成系统的「窗口」菜单，自动列出已开窗口
    let window_menu = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        &crate::l10n!("Window" | "窗口"),
        true,
        &[
            &PredefinedMenuItem::minimize(app, Some(&crate::l10n!("Minimize" | "最小化")))?,
            &PredefinedMenuItem::maximize(app, Some(&crate::l10n!("Zoom" | "缩放")))?,
        ],
    )?;

    Menu::with_items(
        app,
        &[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu],
    )
}

pub fn on_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    match event.id().as_ref() {
        // 关哪一个由前端决定（它才知道当前标签、有没有弹框开着），这里只转发
        CLOSE_TAB => {
            let _ = app.emit("close-tab", ());
        }
        CLOSE_WINDOW => {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.close();
            }
        }
        _ => {}
    }
}
