//! 应用入口：注册受管状态、插件、资源协议、菜单与全部 IPC 命令。
//!
//! 这里只做接线。业务逻辑在各 domain 模块里，命令层（`commands.rs`）是薄薄一层转发 ——
//! 新增命令除了在那边写函数，还得加进下面的 `generate_handler!`，漏了要到运行时才炸。

mod commands;
mod config;
mod discover;
#[cfg(test)]
mod e2e;
mod editor;
mod error;
mod export;
mod i18n;
mod index;
mod launch;
mod links;
mod marks;
mod memory;
#[cfg(target_os = "macos")]
mod menu;
mod opened;
mod project;
mod protocol;
mod refpath;
mod scan;
mod search;
mod space;
mod state;

use opened::OpenQueue;
use state::AppState;
use tauri::Manager;

/// 系统要求打开这些文件：排队、通知前端来取，并把窗口带到前面。
fn open_files(app: &tauri::AppHandle, paths: impl IntoIterator<Item = std::path::PathBuf>) {
    use tauri::Emitter;
    app.state::<OpenQueue>().push(paths);
    let _ = app.emit("open-file", ());
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Windows / Linux 上每次「打开方式」都会再起一个进程，把文件放在命令行参数里。
    // 转交给已开着的窗口：两个进程各持一份配置，后写的会盖掉先写的。必须是第一个注册的插件。
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        open_files(app, opened::files_in_args(args, std::path::Path::new(&cwd)));
    }));
    let builder = builder
        // 必须在 build 之前注册：冷启动时 macOS 的文件打开事件先于 setup 到达
        .manage(OpenQueue::default())
        .manage(export::Exports::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // markdown 里的相对图片走这个协议，见 protocol.rs
        .register_uri_scheme_protocol("readout-asset", |ctx, req| {
            protocol::handle(ctx.app_handle(), req)
        });
    // ⌘W 要关标签而不是关窗口，只能换掉默认菜单，见 menu.rs
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu::build).on_menu_event(menu::on_event);
    builder
        .setup(|app| {
            // 启动只读配置，不碰任何工程目录：setup 跑在主线程，窗口此时已经建好，
            // 这里多做一次 IO 就是多一秒白屏。扫描全部按需，由前端点到哪个工程才发起。
            let dir = app.path().app_config_dir()?;
            // 改名前的配置目录与新目录同级、只差标识；搬不动不拦启动，最坏当作首次启动
            if let Some(legacy) = dir.parent().map(|p| p.join(config::LEGACY_IDENTIFIER)) {
                if let Err(e) = config::adopt_legacy_dir(&dir, &legacy) {
                    eprintln!("[readout] failed to migrate the legacy config directory ({e})");
                }
            }
            std::fs::create_dir_all(&dir)?;
            // 首次启动要建默认空间，名字得用对语言，所以先按系统语言定一次，读到配置后再按设置定
            i18n::apply("system");
            let state = AppState::new(dir.join("config.json"));
            i18n::apply(&state.with_config(|cfg| cfg.settings.language.clone()));
            app.manage(state);
            // 冷启动带着文件来的：前端 boot 末尾会来取，这里只排队
            #[cfg(not(target_os = "macos"))]
            if let Ok(cwd) = std::env::current_dir() {
                let args = std::env::args_os().map(|a| a.to_string_lossy().into_owned());
                app.state::<OpenQueue>()
                    .push(opened::files_in_args(args, &cwd));
            }
            // builder 阶段建的菜单早于上面这几行，语言还没定，这里重建一次
            #[cfg(target_os = "macos")]
            app.set_menu(menu::build(app.handle())?)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::config_get,
            commands::platform,
            commands::ui_language,
            commands::settings_patch,
            commands::space_add,
            commands::space_remove,
            commands::space_update,
            commands::space_reorder,
            commands::project_add_many,
            commands::project_move,
            commands::cluster_discover,
            commands::project_remove,
            commands::project_rename,
            commands::project_reorder,
            commands::project_set_path,
            commands::project_set_color,
            commands::project_set_divider,
            commands::project_health,
            commands::ui_state_patch,
            commands::doc_scan,
            commands::doc_read,
            commands::doc_mtime,
            commands::search_docs,
            commands::reveal_in_finder,
            commands::copy_abs_path,
            commands::open_project_file,
            commands::open_in_editor,
            commands::link_resolve,
            commands::asset_resolve,
            commands::open_pending,
            commands::doc_ref_path,
            commands::clipboard_write,
            commands::clipboard_write_image,
            commands::marks_list,
            commands::mark_add,
            commands::mark_update,
            commands::mark_remove,
            commands::read_state_update,
            commands::memory_scan,
            commands::memory_read,
            commands::memory_search,
            commands::memory_claude_home,
            commands::memory_claude_dir_pick,
            commands::memory_claude_dir_reset,
            commands::memory_reveal,
            commands::memory_open_in_editor,
            commands::memory_copy_path,
            commands::export_pdf,
            commands::print_ready,
            commands::export_reveal,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build the Tauri app")
        .run(|app, event| {
            // Finder「打开方式」/ 拖到 Dock 图标：macOS 用 Apple Event 送来文件 URL，
            // 冷启动与运行中都走这一个入口。这里只排队 + 发信号，不碰 AppState ——
            // 冷启动时它可能还没注册。
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = event {
                open_files(app, urls.iter().filter_map(|u| u.to_file_path().ok()));
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}
