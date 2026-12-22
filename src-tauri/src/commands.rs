//! 所有暴露给前端的 IPC 命令，集中在这里定义（注册在 `lib.rs` 的 `generate_handler!`）。
//!
//! 约定：命令只做「参数校验 + 调 domain 模块 + 落盘」，不写业务逻辑本身，
//! 这样 project.rs / scan.rs 都能被 Rust 单测直接覆盖，不必起 webview。
//!
//! **凡是碰文件系统的命令都标 `async`。** Tauri 2 对不带 `async` 的命令直接在主线程执行，
//! 一次几秒的目录遍历就会让整个窗口无响应；标了 `async` 的同步函数会被放到
//! 运行时的线程池上跑，界面最多是转圈。配置的读写锁在 `AppState` 里，并发调用是安全的。

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::config::{now_ts, Config, MemorySettings, OpenTab, Project, Space};
use crate::discover::{self, Discovery};
use crate::editor;
use crate::error::{Error, Result};
use crate::export::{self, Exports, PrintSpec};
use crate::i18n;
use crate::launch;
use crate::links::{self, LinkTarget, Resolved};
use crate::marks;
use crate::memory::{self, MemDir, MemoryHit, MemoryScan};
use crate::opened::{OpenQueue, OpenTarget};
use crate::project::{self, AddManyResult};
use crate::refpath;
use crate::scan::{self, ScanResult};
use crate::search::{self, Scope, SearchHit};
use crate::space;
use crate::state::AppState;

#[tauri::command]
pub fn config_get(state: State<AppState>) -> Config {
    state.config()
}

/// 生效的界面语言（"en" / "zh-CN"）。设置里可能是「跟随系统」，系统语言只有 Rust 读得准：
/// webview 的 navigator.language 在 macOS 上受 Info.plist 声明的本地化影响，不一定是系统语言。
#[tauri::command]
pub fn ui_language() -> &'static str {
    i18n::current()
}

/// 当前平台（"macos" / "windows" / "linux"）。
/// 前端据此决定系统栏两侧留白的方向 —— macOS 的窗口按钮在左，Windows 在右。
#[tauri::command]
pub fn platform() -> &'static str {
    std::env::consts::OS
}

// ——————————————————————— 空间 ———————————————————————

#[tauri::command(async)]
pub fn space_add(state: State<AppState>, name: String) -> Result<Space> {
    state.update(|cfg| space::add(cfg, &name))
}

/// 删除空间。组内工程一并取消挂载（不动磁盘文件），因此要把它们的扫描缓存作废。
#[tauri::command(async)]
pub fn space_remove(state: State<AppState>, id: String) -> Result<()> {
    let removed = state.update(|cfg| space::remove(cfg, &id))?;
    for pid in &removed {
        state.index.invalidate(pid);
    }
    Ok(())
}

/// 部分更新空间。每个字段可选，只覆盖传了的。
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpacePatch {
    pub name: Option<String>,
}

#[tauri::command(async)]
pub fn space_update(state: State<AppState>, id: String, patch: SpacePatch) -> Result<Space> {
    state.update(|cfg| space::update(cfg, &id, space::Patch { name: patch.name }))
}

#[tauri::command(async)]
pub fn space_reorder(state: State<AppState>, ids: Vec<String>) -> Result<()> {
    state.update(|cfg| space::reorder(cfg, &ids))
}

// ——————————————————————— 工程 ———————————————————————

/// 一次写操作前后的工程 id 差集：挂父目录会吸收子工程，它们的扫描缓存得跟着作废。
fn invalidate_gone(state: &State<AppState>, before: &[String]) {
    let after = project_ids(state);
    for id in before.iter().filter(|id| !after.contains(id)) {
        state.index.invalidate(id);
    }
}

fn project_ids(state: &State<AppState>) -> Vec<String> {
    state.with_config(|cfg| cfg.projects.iter().map(|p| p.id.clone()).collect())
}

/// 把工程移到另一个空间。只改归属，不碰磁盘，也不必作废扫描缓存。
#[tauri::command(async)]
pub fn project_move(state: State<AppState>, id: String, space_id: String) -> Result<Project> {
    state.update(|cfg| project::move_to_space(cfg, &id, &space_id))
}

/// 扫描一个目录，给出值得单独挂载的候选文档簇。
/// 目录来自系统文件对话框，所以这里收绝对路径 —— 与 `project_add_many` 一致。
#[tauri::command(async)]
pub fn cluster_discover(state: State<AppState>, path: String) -> Result<Discovery> {
    let root = project::normalize_dir(&path)?;
    Ok(state.with_config(|cfg| discover::discover(&root, cfg)))
}

/// 挂载目录的唯一入口，单选多选都走这里。没挂上的目录不算命令失败，各自的去向在返回值里，
/// 前端必须展示；这里的 `Err` 只剩「配置写不了盘」，那时整批都没挂上。
///
/// `absorb` 为真表示用户已确认「并入已挂载的工程」。默认不并入：
/// 会并入的目录只在返回值的 `pending` 里报告，由前端问过用户再带着 `absorb = true` 重发。
/// 被并入的工程若已不在配置里，前端要重新拉一次 `config_get`，本地拼接会漏掉它们。
#[tauri::command(async)]
pub fn project_add_many(
    state: State<AppState>,
    space_id: String,
    paths: Vec<String>,
    absorb: Option<bool>,
) -> Result<AddManyResult> {
    let before = project_ids(&state);
    let absorb = absorb.unwrap_or(false);
    let out = state.update(|cfg| Ok(project::add_many(cfg, &space_id, &paths, absorb)))?;
    invalidate_gone(&state, &before);
    Ok(out)
}

#[tauri::command(async)]
pub fn project_remove(state: State<AppState>, id: String) -> Result<()> {
    state.update(|cfg| project::remove(cfg, &id))?;
    state.index.invalidate(&id);
    Ok(())
}

#[tauri::command(async)]
pub fn project_rename(state: State<AppState>, id: String, name: String) -> Result<Project> {
    state.update(|cfg| project::rename(cfg, &id, &name))
}

/// 设置工程强调色（栏 1 文件夹图标着色）。空串 = 清除自定义色。
#[tauri::command(async)]
pub fn project_set_color(state: State<AppState>, id: String, color: String) -> Result<Project> {
    state.update(|cfg| project::set_color(cfg, &id, &color))
}

/// 栏 1 里这个工程上方的分组（把一个空间里的工程分组），`label` 为空 = 无名分组，只画线。
#[tauri::command(async)]
pub fn project_set_divider(
    state: State<AppState>,
    id: String,
    divider: bool,
    label: Option<String>,
) -> Result<Project> {
    state.update(|cfg| project::set_divider(cfg, &id, divider, label.as_deref()))
}

/// 重新定位项目源目录。同时清掉该项目的扫描缓存 —— 路径都变了，旧结果没意义。
#[tauri::command(async)]
pub fn project_set_path(state: State<AppState>, id: String, path: String) -> Result<Project> {
    let p = state.update(|cfg| project::set_path(cfg, &id, &path))?;
    state.index.invalidate(&id);
    Ok(p)
}

/// 栏 1 拖动排序：顺序连同分组标记一起回传，一次落盘。
#[tauri::command(async)]
pub fn project_reorder(
    state: State<AppState>,
    space_id: String,
    items: Vec<project::OrderItem>,
) -> Result<()> {
    state.update(|cfg| project::arrange(cfg, &space_id, &items))
}

/// 部分更新 UI 状态。前端拖列宽 / 折叠目录会高频触发，
/// 因此前端侧做去抖后再调这里；每个字段都是 Option，只覆盖传了的。
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPatch {
    pub last_space_id: Option<String>,
    pub last_project_id: Option<String>,
    /// (标签列表, 激活的下标)。整份替换：开、关、替换预览、转正都会改动整条标签栏，
    /// 逐条 patch 反而要在两边各维护一套合并规则。
    pub tabs: Option<(Vec<OpenTab>, usize)>,
    pub sidebar_collapsed: Option<bool>,
    pub list_mode: Option<(String, String)>, // (projectId, mode)
    pub expanded_dirs: Option<(String, Vec<String>)>, // (projectId, dirs)
    pub column_widths: Option<Vec<u32>>,
    pub toc_w: Option<u32>,
    /// (projectId, rel, scrollTop)
    pub scroll_top: Option<(String, String, u32)>,
    pub rail_pinned: Option<bool>,
    pub toc_hidden: Option<bool>,
    pub space_all: Option<bool>,
    /// 整份替换，长度由 `RECENT_KEEP` 截断
    pub recent_projects: Option<Vec<String>>,
}

/// 切换器置顶的「最近」只露三个，多留几个是为了删掉工程后还有得补
const RECENT_KEEP: usize = 8;

#[tauri::command(async)]
pub fn ui_state_patch(state: State<AppState>, patch: UiPatch) -> Result<()> {
    state.update(|cfg| {
        let ui = &mut cfg.ui_state;
        if let Some(v) = patch.last_space_id {
            ui.last_space_id = Some(v);
        }
        if let Some(v) = patch.last_project_id {
            ui.last_project_id = Some(v);
        }
        if let Some((tabs, active)) = patch.tabs {
            ui.tabs = tabs;
            ui.active_tab = active;
        }
        if let Some(v) = patch.sidebar_collapsed {
            ui.sidebar_collapsed = v;
        }
        if let Some((pid, mode)) = patch.list_mode {
            ui.list_mode_by_project.insert(pid, mode);
        }
        if let Some((pid, dirs)) = patch.expanded_dirs {
            ui.expanded_dirs.insert(pid, dirs);
        }
        if let Some(v) = patch.column_widths {
            ui.column_widths = v;
        }
        if let Some(v) = patch.toc_w {
            ui.toc_w = Some(v);
        }
        if let Some((pid, rel, top)) = patch.scroll_top {
            ui.remember_scroll(&pid, &rel, top);
        }
        if let Some(v) = patch.rail_pinned {
            ui.rail_pinned = v;
        }
        if let Some(v) = patch.toc_hidden {
            ui.toc_hidden = v;
        }
        if let Some(v) = patch.space_all {
            ui.space_all = v;
        }
        if let Some(mut v) = patch.recent_projects {
            v.truncate(RECENT_KEEP);
            ui.recent_projects = v;
        }
        Ok(())
    })
}

/// 部分更新设置。每个字段可选，只覆盖传了的。
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPatch {
    pub theme: Option<String>,
    pub font_size: Option<u32>,
    pub content_width: Option<u32>,
    pub default_list_mode: Option<String>,
    pub language: Option<String>,
    pub use_gitignore: Option<bool>,
    pub exclude_dirs: Option<Vec<String>>,
    pub editor: Option<String>,
    /// 记忆设置整份替换：字段之间互相牵连（关掉 claude 时子目录选项无意义），逐项 patch 反而绕。
    pub memory: Option<MemorySettings>,
    pub ref_path: Option<String>,
}

#[tauri::command(async)]
pub fn settings_patch(
    app: AppHandle,
    state: State<AppState>,
    patch: SettingsPatch,
) -> Result<Config> {
    let language = patch.language.is_some();
    // 「哪些算文档」的规则变了，所有工程的扫描缓存都得作废，
    // 否则设置改完列表纹丝不动，用户会以为没生效
    let rescan = patch.exclude_dirs.is_some() || patch.use_gitignore.is_some();
    let cfg = state.update(|cfg| {
        let st = &mut cfg.settings;
        if let Some(v) = patch.exclude_dirs {
            st.exclude_dirs = v
                .into_iter()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
        }
        if let Some(v) = patch.editor {
            st.editor = v.trim().to_string();
        }
        if let Some(v) = patch.theme {
            st.theme = v;
        }
        if let Some(v) = patch.language {
            if !i18n::CHOICES.contains(&v.as_str()) {
                crate::bail!("Unknown language: {v}" | "未知的语言：{v}");
            }
            st.language = v;
        }
        if let Some(v) = patch.font_size {
            st.font_size = v.clamp(11, 24);
        }
        if let Some(v) = patch.content_width {
            st.content_width = v.clamp(560, 1400);
        }
        if let Some(v) = patch.default_list_mode {
            st.default_list_mode = v;
        }
        if let Some(v) = patch.use_gitignore {
            st.use_gitignore = v;
        }
        if let Some(v) = patch.memory {
            // 配置目录是绝对路径，只认 Rust 侧选择框写进来的那份，前端整份回传时原样保留
            let claude_dir = st.memory.claude_dir.take();
            st.memory = MemorySettings { claude_dir, ..v };
        }
        if let Some(v) = patch.ref_path {
            if !refpath::FORMS.contains(&v.as_str()) {
                crate::bail!("Unknown path format: {v}" | "未知的路径形式：{v}");
            }
            st.ref_path = v;
        }
        Ok(cfg.clone())
    })?;
    if language {
        i18n::apply(&cfg.settings.language);
        #[cfg(target_os = "macos")]
        app.set_menu(crate::menu::build(&app)?)?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = &app;
    if rescan {
        state.index.invalidate_all();
    }
    Ok(cfg)
}

/// 探测项目源目录是否还在（被移动/删除时栏 1 要标红）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectHealth {
    pub id: String,
    pub exists: bool,
}

#[tauri::command(async)]
pub fn project_health(state: State<AppState>) -> Vec<ProjectHealth> {
    state.with_config(|cfg| {
        cfg.projects
            .iter()
            .map(|p| ProjectHealth {
                id: p.id.clone(),
                exists: p.path.is_dir(),
            })
            .collect()
    })
}

// ——————————————————————— 文档 ———————————————————————

/// 取项目的文档清单。返回值里同时含「树」和「平铺」两种投影 ——
/// 一次扫描供栏 2 的两个视图共用，切换视图不再发 IPC。
///
/// `force` 由前端在切换工程、窗口获焦时传 true：没有文件监听，
/// 这两个时刻就是「用户可能刚在外面改了东西」的信号。
#[tauri::command(async)]
pub fn doc_scan(
    state: State<AppState>,
    project_id: String,
    force: Option<bool>,
) -> Result<ScanResult> {
    let (root, name, excludes, use_gitignore) = state.with_config(|cfg| {
        let p = cfg.project(&project_id);
        (
            p.map(|p| p.path.clone()),
            p.map(|p| p.name.clone()).unwrap_or_default(),
            cfg.effective_excludes(&project_id),
            cfg.settings.use_gitignore,
        )
    });
    let Some(root) = root else {
        crate::bail!("Project not found: {project_id}" | "项目不存在：{project_id}");
    };
    if !root.is_dir() {
        crate::bail!(
            "Source folder is missing: {}" | "源目录已失效：{}",
            root.display()
        );
    }

    let result = state.index.get_or_scan(
        &project_id,
        &root,
        &name,
        &excludes,
        use_gitignore,
        force.unwrap_or(false),
    );
    Ok((*result).clone())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocContent {
    pub rel: String,
    /// 与扫描同一套规则算出的标题。标签页靠它显示名字 ——
    /// 从链接或「打开方式」进来的文档，前端手里没有清单可查。
    pub title: String,
    pub text: String,
    pub mtime: i64,
}

/// 读一篇文档。路径经 `resolve_in_root` 校验，杜绝 `../` 越界。
#[tauri::command(async)]
pub fn doc_read(state: State<AppState>, project_id: String, rel: String) -> Result<DocContent> {
    let full = abs_of(&state, &project_id, Some(&rel))?;
    let text = std::fs::read_to_string(&full).map_err(|e| {
        Error::msg(crate::l10n!(
            "Could not read the file: {e}" | "读取失败：{e}"
        ))
    })?;
    let mtime = full.metadata().map(|m| scan::mtime_of(&m)).unwrap_or(0);
    let title = scan::title_of_text(&text, &rel);
    Ok(DocContent {
        rel,
        title,
        text,
        mtime,
    })
}

/// 一篇文档当前的修改时间。正文打开期间前端每几秒问一次，变了才重读 ——
/// 这是文件监听的替代品：一次 stat 的代价可以忽略，而且只盯着正在看的这一篇。
#[tauri::command(async)]
pub fn doc_mtime(state: State<AppState>, project_id: String, rel: String) -> Result<i64> {
    let full = abs_of(&state, &project_id, Some(&rel))?;
    Ok(full.metadata().map(|m| scan::mtime_of(&m)).unwrap_or(0))
}

/// 解析项目内相对路径为绝对路径。内部复用，不直接暴露给前端 ——
/// 绝对路径一旦交给前端，webview 就有了「打开任意文件」的能力。
/// 根可以是已挂载工程，也可以是系统「打开方式」登记的临时根，边界校验一视同仁。
fn abs_of(
    state: &State<AppState>,
    project_id: &str,
    rel: Option<&str>,
) -> Result<std::path::PathBuf> {
    let Some(root) = state.root_of(project_id) else {
        crate::bail!("Project not found: {project_id}" | "项目不存在：{project_id}");
    };
    match rel {
        Some(r) if !r.is_empty() => scan::resolve_in_root(&root, r),
        _ => Ok(root),
    }
}

/// 在 Finder / 资源管理器中定位。**打开动作在 Rust 侧完成**：
/// 前端只给 project_id + 相对路径，绝对路径不出进程，
/// 于是 webview 无论如何都无法请求打开项目之外的文件。
#[tauri::command(async)]
pub fn reveal_in_finder(
    app: AppHandle,
    state: State<AppState>,
    project_id: String,
    rel: Option<String>,
) -> Result<()> {
    let target = abs_of(&state, &project_id, rel.as_deref())?;
    app.opener().reveal_item_in_dir(&target).map_err(|e| {
        Error::msg(crate::l10n!(
            "Could not show the file: {e}" | "无法定位文件：{e}"
        ))
    })
}

/// 复制文档的绝对路径到剪贴板。路径解析与剪贴板写入都在 Rust 侧完成，
/// 绝对路径不出进程 —— 与 reveal_in_finder / open_in_editor 同一安全边界。
#[tauri::command(async)]
pub fn copy_abs_path(
    state: State<AppState>,
    project_id: String,
    rel: Option<String>,
) -> Result<()> {
    let target = abs_of(&state, &project_id, rel.as_deref())?;
    let text = target.to_string_lossy().to_string();
    arboard::Clipboard::new()
        .and_then(|mut cb| cb.set_text(text))
        .map_err(|e| {
            Error::msg(crate::l10n!(
                "Could not copy to the clipboard: {e}" | "无法复制到剪贴板：{e}"
            ))
        })
}

/// 「复制给 agent」时写进提示词的文档路径，形式由设置 `refPath` 决定（见 `refpath.rs`）。
/// 提示词本身在前端拼：要用到正文 DOM 算出的行号与章节，Rust 侧没有。
#[tauri::command(async)]
pub fn doc_ref_path(state: State<AppState>, project_id: String, rel: String) -> Result<String> {
    let abs = abs_of(&state, &project_id, Some(&rel))?;
    let form = state.with_config(|cfg| cfg.settings.ref_path.clone());
    Ok(refpath::format(&abs, &form))
}

/// 把一段文本写进系统剪贴板。webview 里的 navigator.clipboard 在 WKWebView 下受限，
/// 复制高亮原文 / 批注这类纯文本统一走这里。
#[tauri::command(async)]
pub fn clipboard_write(text: String) -> Result<()> {
    arboard::Clipboard::new()
        .and_then(|mut cb| cb.set_text(text))
        .map_err(|e| {
            Error::msg(crate::l10n!(
                "Could not copy to the clipboard: {e}" | "无法复制到剪贴板：{e}"
            ))
        })
}

/// 把一张 RGBA 位图写进系统剪贴板（图表「复制为图片」）。像素走原始二进制请求体，
/// 宽高放在请求头：十几 MB 的像素若走 JSON 数组要膨胀好几倍；webview 自己的
/// 剪贴板写图片在 WKWebView 下不可靠，与 `clipboard_write` 同理放到 Rust 侧。
#[tauri::command]
pub async fn clipboard_write_image(request: tauri::ipc::Request<'_>) -> Result<()> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(Error::msg(crate::l10n!(
            "Unexpected image data format" | "图片数据格式不对"
        )));
    };
    let dim =
        |key: &str| -> Option<usize> { request.headers().get(key)?.to_str().ok()?.parse().ok() };
    let (Some(width), Some(height)) = (dim("x-width"), dim("x-height")) else {
        return Err(Error::msg(crate::l10n!(
            "Image dimensions are missing" | "缺少图片尺寸"
        )));
    };
    if width == 0
        || height == 0
        || width.checked_mul(height).and_then(|n| n.checked_mul(4)) != Some(bytes.len())
    {
        return Err(Error::msg(crate::l10n!(
            "Image dimensions do not match the data" | "图片尺寸与数据不符"
        )));
    }
    let image = arboard::ImageData {
        width,
        height,
        bytes: std::borrow::Cow::Borrowed(bytes),
    };
    arboard::Clipboard::new()
        .and_then(|mut cb| cb.set_image(image))
        .map_err(|e| {
            Error::msg(crate::l10n!(
                "Could not copy to the clipboard: {e}" | "无法复制到剪贴板：{e}"
            ))
        })
}

/// 用系统默认应用打开项目内的某个文件（pdf / 图片 / 压缩包…）。
/// 同样只接受项目内相对路径。
///
/// 只有「打开即查看」的类型才真的打开，其余（脚本、程序、目录…）改为在文件管理器里定位，
/// 理由见 `launch.rs`。返回是否真的打开了，前端据此告诉用户发生了什么。
#[tauri::command(async)]
pub fn open_project_file(
    app: AppHandle,
    state: State<AppState>,
    project_id: String,
    rel: String,
) -> Result<bool> {
    let target = abs_of(&state, &project_id, Some(&rel))?;
    if !launch::is_viewable(&target) {
        return app
            .opener()
            .reveal_item_in_dir(&target)
            .map(|_| false)
            .map_err(|e| {
                Error::msg(crate::l10n!(
                    "Could not show the file: {e}" | "无法定位文件：{e}"
                ))
            });
    }
    app.opener()
        .open_path(target.to_string_lossy(), None::<&str>)
        .map(|_| true)
        .map_err(|e| {
            Error::msg(crate::l10n!(
                "Could not open the file: {e}" | "无法打开文件：{e}"
            ))
        })
}

/// 用用户设置的编辑器打开文档，可带行号。编辑器未设置时退回系统默认应用。
/// 与 `open_project_file` 一样只接受 `(project_id, rel)`。
#[tauri::command(async)]
pub fn open_in_editor(
    app: AppHandle,
    state: State<AppState>,
    project_id: String,
    rel: String,
    line: Option<usize>,
) -> Result<()> {
    let target = abs_of(&state, &project_id, Some(&rel))?;
    let editor = state.with_config(|cfg| cfg.settings.editor.clone());
    if editor.trim().is_empty() {
        return app
            .opener()
            .open_path(target.to_string_lossy(), None::<&str>)
            .map_err(|e| {
                Error::msg(crate::l10n!(
                    "Could not open the file: {e}" | "无法打开文件：{e}"
                ))
            });
    }
    editor::open(&editor, &target, line)
}

/// 解析文档里的链接落在哪个已挂载工程。跨挂载点的链接（`../../x.md`）靠它才能跳。
#[tauri::command(async)]
pub fn link_resolve(
    state: State<AppState>,
    project_id: String,
    from_rel: String,
    target: String,
) -> Option<LinkTarget> {
    let from_root = state.root_of(&project_id)?;
    links::resolve(&state.roots(), &from_root, &from_rel, &target)
}

/// 解析文档里的一张图片：相对路径越出了挂载点、写成了绝对路径，或者按约定路径没找到时，前端来问这里。
/// 与 `link_resolve` 同一套规则，但区分「不存在」与「在、但没挂载」—— 图片占位要告诉用户是哪一种。
#[tauri::command(async)]
pub fn asset_resolve(
    state: State<AppState>,
    project_id: String,
    from_rel: String,
    target: String,
) -> Resolved {
    match state.root_of(&project_id) {
        Some(from_root) => links::resolve_full(&state.roots(), &from_root, &from_rel, &target),
        None => Resolved::Missing,
    }
}

// ——————————————————————— 系统「打开方式」 ———————————————————————

/// 取走系统送来、尚未处理的打开请求。前端在启动完成时调一次（冷启动的文件在这里），
/// 之后每收到一次 `open-file` 事件再调一次 —— 事件只是「来拿」的信号，队列才是真源。
/// 翻译失败的（文件已删、是个目录）直接丢弃：系统「打开方式」送来的路径不会有别的解释。
#[tauri::command(async)]
pub fn open_pending(queue: State<OpenQueue>, state: State<AppState>) -> Vec<OpenTarget> {
    queue
        .take()
        .iter()
        .filter_map(|p| state.classify_open(p).ok())
        .collect()
}

// ——————————————————————— 搜索 ———————————————————————

/// 全文搜索。范围由 `projectId` / `spaceId` 决定，两者都为空则搜全部工程；
/// 匹配字段由 `fields` 决定（标题/正文/文件名，可多选），为空则全选。
/// 第一次调用会把范围内的工程扫一遍建立文件清单（有缓存，之后很快）。
#[tauri::command(async)]
pub fn search_docs(
    state: State<AppState>,
    query: String,
    project_id: Option<String>,
    space_id: Option<String>,
    fields: Option<search::Fields>,
    limit: Option<usize>,
) -> Vec<SearchHit> {
    state.with_config(|cfg| {
        search::search(
            cfg,
            &state.index,
            &query,
            Scope {
                project_id: project_id.as_deref(),
                space_id: space_id.as_deref(),
            },
            fields.unwrap_or_else(search::Fields::all),
            limit.unwrap_or(60),
        )
    })
}

// ——————————————————————— 高亮与已读 ———————————————————————

/// 范围内全部标注（⌘K 的标注范围）。`projectId` 优先于 `spaceId`，都空则是全部。
#[tauri::command(async)]
pub fn marks_list(
    state: State<AppState>,
    space_id: Option<String>,
    project_id: Option<String>,
) -> Vec<marks::MarkHit> {
    state.with_config(|cfg| {
        marks::list(
            cfg,
            &state.index,
            space_id.as_deref(),
            project_id.as_deref(),
        )
    })
}

/// 新增一条高亮。id 由前端生成(uuid),校验与写入在 `marks` 模块。
#[tauri::command(async)]
pub fn mark_add(
    state: State<AppState>,
    project_id: String,
    rel: String,
    mark: crate::config::Mark,
) -> Result<()> {
    state.update(|cfg| marks::add(cfg, &project_id, &rel, mark))
}

/// 改某条高亮的颜色与批注。note = None 或空白表示清空批注;全量覆盖。
#[tauri::command(async)]
pub fn mark_update(
    state: State<AppState>,
    project_id: String,
    rel: String,
    id: String,
    color: String,
    note: Option<String>,
) -> Result<()> {
    state.update(|cfg| marks::update(cfg, &project_id, &rel, &id, &color, note))
}

#[tauri::command(async)]
pub fn mark_remove(
    state: State<AppState>,
    project_id: String,
    rel: String,
    id: String,
) -> Result<()> {
    state.update(|cfg| marks::remove(cfg, &project_id, &rel, &id))
}

/// 更新已读状态。done 一旦写入不回退(remember_read 内部保证)。
#[tauri::command(async)]
pub fn read_state_update(
    state: State<AppState>,
    project_id: String,
    rel: String,
    status: String,
    percent: u8,
) -> Result<()> {
    state.update(|cfg| marks::read_update(cfg, &project_id, &rel, &status, percent))
}

// ——————————————————————— agent 记忆 ———————————————————————
//
// 记忆文件在工程目录之外，前端只拿得到不透明的 key。每个命令都重新算一遍该工程的记忆目录，
// 再在那个目录里走 resolve_in_root —— 与文档同一道边界，webview 碰不到别的文件。

/// 工程根与记忆设置，外加它名下的 Claude Code 记忆目录。
fn memory_dirs(
    state: &AppState,
    project_id: &str,
) -> Result<(std::path::PathBuf, MemorySettings, Vec<MemDir>)> {
    let (root, st) = state.with_config(|cfg| {
        (
            cfg.project(project_id).map(|p| p.path.clone()),
            cfg.settings.memory.clone(),
        )
    });
    let Some(root) = root else {
        crate::bail!("Project not found: {project_id}" | "项目不存在：{project_id}");
    };
    let claude_on = st.agents.iter().any(|a| a == memory::AGENT_CLAUDE);
    let dirs = match (
        claude_on,
        memory::claude_projects_dir(st.claude_dir.as_deref()),
    ) {
        (true, Some(pd)) => memory::claude_dirs(&pd, &root, st.sub_dirs, st.worktrees),
        _ => Vec::new(),
    };
    Ok((root, st, dirs))
}

/// key → 磁盘上的记忆文件。
fn memory_file(state: &AppState, project_id: &str, key: &str) -> Result<std::path::PathBuf> {
    let Some((agent, workdir, file)) = memory::parse_key(key) else {
        crate::bail!("Invalid memory: {key}" | "无效的记忆：{key}");
    };
    let (_, _, dirs) = memory_dirs(state, project_id)?;
    let Some(md) = dirs
        .iter()
        .find(|d| agent == memory::AGENT_CLAUDE && d.workdir == workdir)
    else {
        crate::bail!("This memory no longer exists: {file}" | "记忆已不存在：{file}");
    };
    scan::resolve_in_root(&md.dir, file)
}

/// 一个工程的记忆：全部条目与说明文件。要读记忆目录、可能还要扫工程，所以标 async。
#[tauri::command(async)]
pub fn memory_scan(state: State<AppState>, project_id: String) -> Result<MemoryScan> {
    let (root, st, dirs) = memory_dirs(&state, &project_id)?;
    if !root.is_dir() {
        crate::bail!(
            "Source folder is missing: {}" | "源目录已失效：{}",
            root.display()
        );
    }
    let (name, excludes, use_gitignore) = state.with_config(|cfg| {
        (
            cfg.project(&project_id)
                .map(|p| p.name.clone())
                .unwrap_or_default(),
            cfg.effective_excludes(&project_id),
            cfg.settings.use_gitignore,
        )
    });
    // 嵌套工程里的说明文件靠扫描结果找；走缓存，不额外读盘
    let docs = state
        .index
        .get_or_scan(&project_id, &root, &name, &excludes, use_gitignore, false);
    let doc_rels: Vec<String> = docs.flat.iter().map(|d| d.rel.clone()).collect();
    Ok(memory::scan(&memory::Input {
        project_id: &project_id,
        root: &root,
        settings: &st,
        dirs: &dirs,
        doc_rels: &doc_rels,
        claude_home: memory::claude_home_info(st.claude_dir.as_deref()),
        now: now_ts(),
    }))
}

/// 生效的 Claude Code 配置目录与来源，设置页展示用。只读环境与配置，不碰磁盘。
#[tauri::command]
pub fn memory_claude_home(state: State<AppState>) -> Option<memory::ClaudeHome> {
    let custom = state.with_config(|cfg| cfg.settings.memory.claude_dir.clone());
    memory::claude_home_info(custom.as_deref())
}

/// 在 Rust 侧弹选择框指定 Claude Code 配置目录：绝对路径不经前端，与导出 PDF 同一个做法。
/// 用户取消返回 None。
#[tauri::command(async)]
pub fn memory_claude_dir_pick(app: AppHandle, state: State<AppState>) -> Result<Option<Config>> {
    let start = state
        .with_config(|cfg| cfg.settings.memory.claude_dir.clone())
        .or_else(|| memory::claude_home(None).map(|(d, _)| d))
        .filter(|d| d.is_dir());
    let mut dialog = app.dialog().file().set_title(crate::l10n!(
        "Choose the Claude Code configuration folder" | "选择 Claude Code 配置目录"
    ));
    if let Some(dir) = start {
        dialog = dialog.set_directory(dir);
    }
    if let Some(main) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&main);
    }
    let Some(picked) = dialog.blocking_pick_folder() else {
        return Ok(None);
    };
    let picked = picked
        .into_path()
        .map_err(|e| Error::msg(crate::l10n!("Invalid folder: {e}" | "目录无效：{e}")))?;
    let dir = memory::check_claude_home(&picked)?;
    state
        .update(|cfg| {
            cfg.settings.memory.claude_dir = Some(dir);
            Ok(cfg.clone())
        })
        .map(Some)
}

/// 恢复成按环境变量 / 默认目录找。
#[tauri::command(async)]
pub fn memory_claude_dir_reset(state: State<AppState>) -> Result<Config> {
    state.update(|cfg| {
        cfg.settings.memory.claude_dir = None;
        Ok(cfg.clone())
    })
}

/// ⌘K 的「记忆」范围：搜标题、描述与正文。范围规则与 `search_docs` 相同。
#[tauri::command(async)]
pub fn memory_search(
    state: State<AppState>,
    query: String,
    project_id: Option<String>,
    space_id: Option<String>,
    limit: Option<usize>,
) -> Vec<MemoryHit> {
    let scope = Scope {
        project_id: project_id.as_deref(),
        space_id: space_id.as_deref(),
    };
    let projects: Vec<(String, String)> = state.with_config(|cfg| {
        cfg.projects
            .iter()
            .filter(|p| scope.accepts(p))
            .map(|p| (p.id.clone(), p.name.clone()))
            .collect()
    });
    let targets: Vec<memory::SearchTarget> = projects
        .iter()
        .filter_map(|(id, name)| {
            let (_, _, dirs) = memory_dirs(&state, id).ok()?;
            Some(memory::SearchTarget {
                project_id: id,
                project_name: name,
                dirs,
            })
        })
        .collect();
    memory::search(&targets, &query, limit.unwrap_or(60))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryDoc {
    pub key: String,
    pub text: String,
    pub mtime: i64,
}

#[tauri::command(async)]
pub fn memory_read(state: State<AppState>, project_id: String, key: String) -> Result<MemoryDoc> {
    let full = memory_file(&state, &project_id, &key)?;
    let text = std::fs::read_to_string(&full).map_err(|e| {
        Error::msg(crate::l10n!(
            "Could not read the file: {e}" | "读取失败：{e}"
        ))
    })?;
    let mtime = full.metadata().map(|m| scan::mtime_of(&m)).unwrap_or(0);
    Ok(MemoryDoc { key, text, mtime })
}

#[tauri::command(async)]
pub fn memory_reveal(
    app: AppHandle,
    state: State<AppState>,
    project_id: String,
    key: String,
) -> Result<()> {
    let target = memory_file(&state, &project_id, &key)?;
    app.opener().reveal_item_in_dir(&target).map_err(|e| {
        Error::msg(crate::l10n!(
            "Could not show the file: {e}" | "无法定位文件：{e}"
        ))
    })
}

#[tauri::command(async)]
pub fn memory_open_in_editor(
    app: AppHandle,
    state: State<AppState>,
    project_id: String,
    key: String,
) -> Result<()> {
    let target = memory_file(&state, &project_id, &key)?;
    let editor = state.with_config(|cfg| cfg.settings.editor.clone());
    if editor.trim().is_empty() {
        return app
            .opener()
            .open_path(target.to_string_lossy(), None::<&str>)
            .map_err(|e| {
                Error::msg(crate::l10n!(
                    "Could not open the file: {e}" | "无法打开文件：{e}"
                ))
            });
    }
    editor::open(&editor, &target, None)
}

#[tauri::command(async)]
pub fn memory_copy_path(state: State<AppState>, project_id: String, key: String) -> Result<()> {
    let target = memory_file(&state, &project_id, &key)?;
    clipboard_write(target.to_string_lossy().into_owned())
}

// ——————————————————————— 导出 PDF ———————————————————————

/// 把一篇文档（或一条记忆）导出成 PDF。流程与取舍见 `export/mod.rs`。
///
/// 保存位置在 Rust 这边问用户：绝对路径从系统对话框直接到这里，不经过前端，
/// 与「命令不接受绝对路径作参数」的边界一致。返回写好的文件名，用户取消时返回 None。
#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub fn export_pdf(
    app: AppHandle,
    state: State<AppState>,
    exports: State<Exports>,
    project_id: String,
    rel: String,
    memory: bool,
    title: String,
    description: Option<String>,
) -> Result<Option<String>> {
    // 先确认目标读得到，别等用户选完位置才说文件没了
    if memory {
        memory_file(&state, &project_id, &rel)?;
    } else {
        abs_of(&state, &project_id, Some(&rel))?;
    }
    let _busy = exports.begin()?;

    let dir = state
        .with_config(|cfg| cfg.ui_state.export_dir.clone())
        .filter(|d| d.is_dir())
        .or_else(|| app.path().download_dir().ok());
    let mut dialog = app
        .dialog()
        .file()
        .set_title(crate::l10n!("Export PDF" | "导出 PDF"))
        .add_filter("PDF", &["pdf"])
        .set_file_name(export::default_file_name(&title));
    if let Some(dir) = dir {
        dialog = dialog.set_directory(dir);
    }
    if let Some(main) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&main);
    }
    let Some(picked) = dialog.blocking_save_file() else {
        return Ok(None);
    };
    let out = picked.into_path().map_err(|e| {
        Error::msg(crate::l10n!(
            "Invalid save location: {e}" | "保存位置无效：{e}"
        ))
    })?;
    let out = export::with_pdf_ext(out);

    let spec = PrintSpec {
        project_id,
        rel,
        memory,
        title,
        description,
    };
    export::export(&app, &exports, &spec, &out)?;

    // 记住目录只是方便下次，写盘失败不该让已经成功的导出报错
    if let Some(parent) = out.parent() {
        let parent = parent.to_path_buf();
        let _ = state.update(|cfg| {
            cfg.ui_state.export_dir = Some(parent);
            Ok(())
        });
    }
    Ok(out.file_name().map(|n| n.to_string_lossy().into_owned()))
}

/// 打印窗口报告「渲染完了，可以印」（或渲染失败的原因）。按调用方窗口的标签对上是哪一次导出。
#[tauri::command]
pub fn print_ready(webview: tauri::Webview, exports: State<Exports>, error: Option<String>) {
    exports.ready(webview.label(), error);
}

/// 在访达 / 资源管理器里显示刚导出的文件。路径由 Rust 记着，前端只说「显示上一个」。
#[tauri::command(async)]
pub fn export_reveal(app: AppHandle, exports: State<Exports>) -> Result<()> {
    let Some(path) = exports.last() else {
        crate::bail!("Nothing has been exported yet" | "还没有导出过文件");
    };
    if !path.exists() {
        crate::bail!(
            "The file is no longer there: {}" | "文件已不在原处：{}",
            path.display()
        );
    }
    app.opener().reveal_item_in_dir(&path).map_err(|e| {
        Error::msg(crate::l10n!(
            "Could not show the file: {e}" | "无法定位文件：{e}"
        ))
    })
}
