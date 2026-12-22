//! 项目（工程）的增删改排序。纯配置层操作，不碰文档扫描。
//!
//! 名称推断：末段是 docs/doc/documentation 时取上一级目录名 ——
//! `~/code/my-note/docs` 应该叫 `my-note`，否则挂几个工程就是一排 `docs`。
//!
//! 工程一定归属某个空间，因此这里的每个写操作都要么带 `space_id`，
//! 要么从既有工程读出它 —— 不存在「没有空间的工程」这种中间态。

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::bail;
use crate::config::{now_ts, Config, Project};
use crate::error::Result;

/// 末段等于这些词时，用父目录名作为项目名。
const GENERIC_DIR_NAMES: &[&str] = &["docs", "doc", "documentation"];

/// 由路径推断项目名。`~/code/my-note/docs` → `my-note`；`~/Work/Research` → `Research`。
pub fn infer_name(path: &Path) -> String {
    let base = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();

    if GENERIC_DIR_NAMES.contains(&base.to_ascii_lowercase().as_str()) {
        if let Some(parent) = path.parent().and_then(|p| p.file_name()) {
            let p = parent.to_string_lossy().to_string();
            if !p.is_empty() {
                return p;
            }
        }
    }
    if base.is_empty() {
        crate::l10n!("Untitled" | "未命名")
    } else {
        base
    }
}

/// 项目名去重：`my-note` 已占用 → `my-note 2`。
///
/// 只在**同一空间内**去重：两个空间各自挂一份「设计文档」是合理的，
/// 而栏 1 一次只列一个空间的工程，不会出现看不懂的重名。
/// `skip_id` 用于重命名场景（自己不算冲突）。
fn dedupe_name(cfg: &Config, space_id: &str, want: &str, skip_id: Option<&str>) -> String {
    let taken = |n: &str| {
        cfg.projects
            .iter()
            .any(|p| p.space_id == space_id && p.name == n && Some(p.id.as_str()) != skip_id)
    };
    if !taken(want) {
        return want.to_string();
    }
    for i in 2..1000 {
        let cand = format!("{want} {i}");
        if !taken(&cand) {
            return cand;
        }
    }
    format!("{want} {}", now_ts())
}

fn new_id() -> String {
    format!("p_{}", &uuid::Uuid::new_v4().simple().to_string()[..8])
}

/// 校验并规范化一个待挂载的目录：必须存在、必须是目录，返回 canonical 路径。
/// canonicalize 会解开软链，配置里存的永远是真实路径 ——
/// 源目录被移动后能明确报「已失效」，而不是悄悄指向一个空壳。
/// 用 dunce 而不是 std 的原因见 `scan::resolve_in_root`。
pub fn normalize_dir(path: &str) -> Result<PathBuf> {
    let expanded = expand_tilde(path);
    let canon = match dunce::canonicalize(&expanded) {
        Ok(p) => p,
        Err(_) => bail!("Path not found: {}" | "路径不存在：{}", expanded.display()),
    };
    if !canon.is_dir() {
        bail!("Not a folder: {}" | "不是目录：{}", canon.display());
    }
    Ok(canon)
}

/// 展开开头的 `~`。命令行/手输路径场景需要。
pub fn expand_tilde(path: &str) -> PathBuf {
    if let Some(rest) = path.strip_prefix("~/") {
        if let Some(home) = crate::config::home_dir() {
            return home.join(rest);
        }
    }
    if path == "~" {
        if let Some(home) = crate::config::home_dir() {
            return home;
        }
    }
    PathBuf::from(path)
}

/// 同一目录已挂载时给出一句带上下文的错误 —— 只说「已挂载」不够，
/// 用户还得知道去哪个空间里找它。
fn reject_if_mounted(cfg: &Config, canon: &Path, skip_id: Option<&str>) -> Result<()> {
    let Some(dup) = cfg
        .projects
        .iter()
        .find(|p| p.path == canon && Some(p.id.as_str()) != skip_id)
    else {
        return Ok(());
    };
    let where_ = cfg
        .space(&dup.space_id)
        .map(|s| crate::l10n!(" in space “{}”" | "空间「{}」的", s.name))
        .unwrap_or_default();
    bail!(
        "This folder is already mounted as “{1}”{0}" | "该目录已挂载为{}「{}」",
        where_,
        dup.name
    )
}

/// 已挂载的工程里，哪一个把 `path` 包在了自己的挂载范围内（不含路径完全相同的）。
///
/// 挂载范围不允许嵌套：父目录挂了，子目录那份就是同一批文件扫两遍、搜出两份。
/// `skip_id` 用于换路径场景（自己不算）。
pub fn covering<'a>(cfg: &'a Config, path: &Path, skip_id: Option<&str>) -> Option<&'a Project> {
    cfg.projects
        .iter()
        .find(|p| p.path != path && path.starts_with(&p.path) && Some(p.id.as_str()) != skip_id)
}

/// 被 `path` 包在内部的已挂载工程（不含路径完全相同的）。挂父目录时它们会被吸收。
fn nested_under(cfg: &Config, path: &Path) -> Vec<String> {
    cfg.projects
        .iter()
        .filter(|p| p.path != path && p.path.starts_with(path))
        .map(|p| p.id.clone())
        .collect()
}

/// 若 `path` 已在某个工程的挂载范围内，给出带上下文的错误。
/// 要点名空间：那个工程可能在别的空间，当前空间的栏 1 里根本看不到它。
fn reject_if_covered(cfg: &Config, canon: &Path, skip_id: Option<&str>) -> Result<()> {
    if let Some(p) = covering(cfg, canon, skip_id) {
        let where_ = cfg
            .space(&p.space_id)
            .map(|s| crate::l10n!(" in space “{}”" | "空间「{}」的", s.name))
            .unwrap_or_default();
        bail!(
            "This folder is already covered by project “{1}”{0}. You can find it in that project’s folder tree" | "该目录已在{}工程「{}」的挂载范围内，直接在它的目录树里就能看到",
            where_,
            p.name
        );
    }
    Ok(())
}

/// 把 `child_id` 并入 `parent_id`：移除子工程，开在它名下的标签、阅读位置、高亮批注、
/// 已读状态都换算到父工程的路径。目录折叠状态与列表视图偏好不换算，随子工程一并丢弃。
fn absorb(cfg: &mut Config, parent_id: &str, child_id: &str) {
    let Some((parent_path, child_path)) = cfg
        .project(parent_id)
        .map(|p| p.path.clone())
        .zip(cfg.project(child_id).map(|p| p.path.clone()))
    else {
        return;
    };
    let was_current = cfg.ui_state.last_project_id.as_deref() == Some(child_id);
    // 先换算再移除：remove 会把子工程名下的标签当残留清掉
    if let Ok(prefix) = child_path.strip_prefix(&parent_path) {
        let prefix = prefix.to_string_lossy().replace('\\', "/");
        for t in cfg
            .ui_state
            .tabs
            .iter_mut()
            .filter(|t| t.project_id == child_id)
        {
            t.project_id = parent_id.to_string();
            if t.memory {
                // 记忆标签的 rel 是记忆 key（agent|workdir|file），换算的是其中的工作目录
                if let (false, Some((agent, wd, file))) =
                    (prefix.is_empty(), crate::memory::parse_key(&t.rel))
                {
                    let wd = if wd.is_empty() {
                        prefix.clone()
                    } else {
                        format!("{prefix}/{wd}")
                    };
                    t.rel = crate::memory::make_key(agent, &wd, file);
                }
            } else if !prefix.is_empty() {
                t.rel = format!("{prefix}/{}", t.rel);
            }
        }
        // 父工程里可能已经开着同一篇，换算后会撞车
        let mut seen = HashSet::new();
        cfg.ui_state
            .tabs
            .retain(|t| seen.insert((t.project_id.clone(), t.rel.clone())));
        // 阅读位置 / 高亮批注 / 已读状态同样跟着走，否则 remove 会把它们当残留清掉
        cfg.ui_state.rehome_docs(child_id, parent_id, &prefix);
    }
    let _ = remove(cfg, child_id);
    if was_current {
        cfg.ui_state.last_project_id = Some(parent_id.to_string());
    }
}

/// 合并配置里已经存在的嵌套挂载：保留父目录那份，吸收子目录那份。
/// 返回是否改了东西。`Config::migrate` 在启动时调它。
pub fn merge_nested(cfg: &mut Config) -> bool {
    let mut changed = false;
    while let Some((parent, child)) = cfg.projects.iter().find_map(|child| {
        covering(cfg, &child.path, None).map(|parent| (parent.id.clone(), child.id.clone()))
    }) {
        absorb(cfg, &parent, &child);
        changed = true;
    }
    changed
}

/// 挂一个目录，不问就并入。界面上的挂载一律走 `add_many`（并入前要用户确认），
/// 这个单目录版本只剩测试在用：搭现场时一步到位，不必每次走两趟确认。
#[cfg(test)]
pub fn add(cfg: &mut Config, space_id: &str, path: &str, name: Option<String>) -> Result<Project> {
    if cfg.space(space_id).is_none() {
        bail!("Space not found: {space_id}" | "空间不存在：{space_id}");
    }
    let canon = normalize_dir(path)?;
    add_canon(cfg, space_id, canon, name)
}

/// 把一个已规范化的目录挂进指定空间。同一路径重复挂载直接报错
/// （而不是静默产生两条同源项目，那样两边的阅读位置会各记一份）。
///
/// 挂载范围不嵌套：目录已在某个工程范围内则拒绝；反过来，新目录包住了已挂载的工程，
/// 那些工程会被吸收进来 —— 这正是「把散挂的子目录收拢成一个父目录」的操作路径。
/// 要不要先问用户由调用方（`add_many`）把关，到了这里就是直接并入。
fn add_canon(
    cfg: &mut Config,
    space_id: &str,
    canon: PathBuf,
    name: Option<String>,
) -> Result<Project> {
    reject_if_mounted(cfg, &canon, None)?;
    reject_if_covered(cfg, &canon, None)?;

    let want = name
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| infer_name(&canon));

    let id = new_id();
    let nested = nested_under(cfg, &canon);
    cfg.projects.push(Project {
        id: id.clone(),
        space_id: space_id.to_string(),
        name: want.clone(),
        path: canon,
        exclude_dirs: Vec::new(),
        color: String::new(),
        divider: false,
        divider_label: None,
        added_at: now_ts(),
    });
    for child in nested {
        absorb(cfg, &id, &child);
    }
    // 吸收之后才去重：被并入的子工程常常就占着这个名字（`X/docs` 推断为「X」），
    // 先去重的话父工程会平白叫成「X 2」，而那个「X」转眼就不存在了
    let unique = dedupe_name(cfg, space_id, &want, Some(&id));
    match cfg.project_mut(&id) {
        None => bail!("Project not found: {id}" | "项目不存在：{id}"),
        Some(p) => {
            p.name = unique;
            Ok(p.clone())
        }
    }
}

/// 同一目录已挂在**别的空间**。不是错误而是一个可以接着走的分支：
/// 挂载路径全局唯一，想在当前空间看到它，把那个工程移过来即可。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Elsewhere {
    pub project_id: String,
    pub name: String,
    pub space_name: String,
    pub path: String,
}

/// 挂上这个目录会并入的一个已挂载工程。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Absorbed {
    pub id: String,
    pub name: String,
    pub space_id: String,
    pub space_name: String,
}

/// 挂上会并入已挂载工程的目录，等用户点头。`path` 是规范化后的路径，确认时原样传回。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingAbsorb {
    pub path: String,
    /// 挂上之后的工程名，确认前先让用户看到。
    pub name: String,
    pub absorbs: Vec<Absorbed>,
}

/// 批量挂载的结果。没挂上的目录不是异常而是结果的一部分：
/// 调用方必须把 `added` 之外的三项都交到用户眼前，否则用户看到的就是「选了却没出现」。
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddManyResult {
    /// 这一批里挂上的工程。
    pub added: Vec<Project>,
    /// 挂不上、也没有后续动作可做的。每条形如「skill：路径不存在…」，前端直接展示。
    pub failed: Vec<String>,
    /// 已挂在别的空间，可以移过来。
    pub elsewhere: Vec<Elsewhere>,
    /// 会并入已挂载的工程，等确认。只在 `absorb = false` 时出现。
    pub pending: Vec<PendingAbsorb>,
}

/// 只取目录名：完整路径太长，而同一批选中的目录通常是同级，名字足够区分。
fn dir_label(path: &Path) -> String {
    path.file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| path.display().to_string())
}

/// 批量挂载，界面上单选目录也走这里。**逐个独立处理**：一条挂不上
/// 不该让其余几个也挂不上，所以各自的去向一起回报，而不是整体失败。
///
/// 一个目录有四种去向：
/// - 挂上（`added`）；
/// - 同一目录已挂在别的空间（`elsewhere`）—— 交给用户决定要不要移过来；
/// - 挂上会并入已挂载的工程（`pending`）—— 并入会让那些工程从各自的空间里消失，
///   连同它们的名称、颜色，所以 `absorb = false` 时只报告、不动手，
///   用户确认后带着 `absorb = true` 再来一次；
/// - 其余被拒的（`failed`）：路径无效、已在当前空间、落在某个已挂载工程的范围内。
pub fn add_many(cfg: &mut Config, space_id: &str, paths: &[String], absorb: bool) -> AddManyResult {
    let mut out = AddManyResult::default();
    if cfg.space(space_id).is_none() {
        out.failed = paths
            .iter()
            .map(|p| {
                crate::l10n!(
                    "{}: Space not found: {space_id}" | "{}：空间不存在：{space_id}",
                    dir_label(Path::new(p))
                )
            })
            .collect();
        return out;
    }

    let mut dirs: Vec<PathBuf> = Vec::new();
    for path in paths {
        match normalize_dir(path) {
            // 同一个目录换种写法选了两次，算一次
            Ok(canon) if dirs.contains(&canon) => {}
            Ok(canon) => dirs.push(canon),
            Err(e) => out.failed.push(crate::l10n!(
                "{}: {e}" | "{}：{e}",
                dir_label(Path::new(path))
            )),
        }
    }
    // 同一批里既有父目录又有它的子目录：父目录那份已经包含子目录，子目录那份略过。
    // 不算失败也不必问 —— 这是用户自己同一次选出来的，而且与先后顺序无关
    let batch = dirs.clone();
    dirs.retain(|d| !batch.iter().any(|o| o != d && d.starts_with(o)));

    for dir in dirs {
        if let Some(dup) = cfg
            .projects
            .iter()
            .find(|p| p.path == dir && p.space_id != space_id)
        {
            out.elsewhere.push(Elsewhere {
                project_id: dup.id.clone(),
                name: dup.name.clone(),
                space_name: space_name(cfg, &dup.space_id),
                path: dir.to_string_lossy().to_string(),
            });
            continue;
        }
        if !absorb {
            let absorbs: Vec<Absorbed> = nested_under(cfg, &dir)
                .iter()
                .filter_map(|id| cfg.project(id))
                .map(|p| Absorbed {
                    id: p.id.clone(),
                    name: p.name.clone(),
                    space_id: p.space_id.clone(),
                    space_name: space_name(cfg, &p.space_id),
                })
                .collect();
            if !absorbs.is_empty() {
                out.pending.push(PendingAbsorb {
                    path: dir.to_string_lossy().to_string(),
                    name: infer_name(&dir),
                    absorbs,
                });
                continue;
            }
        }
        let label = dir_label(&dir);
        match add_canon(cfg, space_id, dir, None) {
            Ok(p) => out.added.push(p),
            Err(e) => out
                .failed
                .push(crate::l10n!("{label}: {e}" | "{label}：{e}")),
        }
    }
    out
}

fn space_name(cfg: &Config, space_id: &str) -> String {
    cfg.space(space_id)
        .map(|s| s.name.clone())
        .unwrap_or_default()
}

pub fn remove(cfg: &mut Config, id: &str) -> Result<()> {
    let before = cfg.projects.len();
    cfg.projects.retain(|p| p.id != id);
    if cfg.projects.len() == before {
        bail!("Project not found: {id}" | "项目不存在：{id}");
    }
    // 顺带清掉该项目的 UI 残留，避免配置文件里越积越多。
    cfg.ui_state.forget_project(id);
    if cfg.ui_state.last_project_id.as_deref() == Some(id) {
        cfg.ui_state.last_project_id = None;
    }
    Ok(())
}

/// 改挂载路径。源目录被移动/重命名后用它「重新定位」，
/// 比删掉重加强：项目 id 不变，折叠状态、上次阅读位置都还在。
pub fn set_path(cfg: &mut Config, id: &str, path: &str) -> Result<Project> {
    let canon = normalize_dir(path)?;
    reject_if_mounted(cfg, &canon, Some(id))?;
    reject_if_covered(cfg, &canon, Some(id))?;
    // 新位置不能包住别的工程：重新定位只换目录、不合并工程。放行的话配置里就有了嵌套挂载，
    // 下次启动会被 `merge_nested` 不声不响地并掉 —— 并入这种事必须在用户眼前发生
    let inside: Vec<&Project> = cfg
        .projects
        .iter()
        .filter(|p| p.id != id && p.path != canon && p.path.starts_with(&canon))
        .collect();
    if let Some(first) = inside.first() {
        let who = match inside.len() {
            1 => crate::l10n!("“{}”" | "「{}」", first.name),
            n => crate::l10n!(
                "“{}” and others ({n} in total)" | "「{}」等 {n} 个",
                first.name
            ),
        };
        bail!("The new location contains mounted projects: {who}. To combine them into one project, mount this folder with “Add project”" | "新位置里有已挂载的工程{who}；要把它们收拢成一个工程，请用「添加工程」挂这个目录");
    }
    match cfg.project_mut(id) {
        None => bail!("Project not found: {id}" | "项目不存在：{id}"),
        Some(p) => {
            p.path = canon;
            Ok(p.clone())
        }
    }
}

pub fn rename(cfg: &mut Config, id: &str, name: &str) -> Result<Project> {
    let name = name.trim();
    if name.is_empty() {
        bail!("The project name can’t be empty" | "项目名不能为空");
    }
    let Some(space_id) = cfg.project(id).map(|p| p.space_id.clone()) else {
        bail!("Project not found: {id}" | "项目不存在：{id}");
    };
    let unique = dedupe_name(cfg, &space_id, name, Some(id));
    match cfg.project_mut(id) {
        None => bail!("Project not found: {id}" | "项目不存在：{id}"),
        Some(p) => {
            p.name = unique;
            Ok(p.clone())
        }
    }
}

/// 设置工程强调色。color 为空串表示清除自定义色。
pub fn set_color(cfg: &mut Config, id: &str, color: &str) -> Result<Project> {
    match cfg.project_mut(id) {
        None => bail!("Project not found: {id}" | "项目不存在：{id}"),
        Some(p) => {
            p.color = color.to_string();
            Ok(p.clone())
        }
    }
}

/// 栏 1 里这个工程上方的分组：要不要分、叫什么。
/// 名字去掉首尾空白后为空就当没起名；去掉分组时名字一并清掉，下次再加不会冒出旧名字。
pub fn set_divider(
    cfg: &mut Config,
    id: &str,
    divider: bool,
    label: Option<&str>,
) -> Result<Project> {
    match cfg.project_mut(id) {
        None => bail!("Project not found: {id}" | "项目不存在：{id}"),
        Some(p) => {
            p.divider = divider;
            p.divider_label = label
                .map(str::trim)
                .filter(|s| divider && !s.is_empty())
                .map(str::to_string);
            Ok(p.clone())
        }
    }
}

/// 把工程移到另一个空间。整理时比「删掉再加回去」强得多 ——
/// 项目 id 不变，阅读位置和折叠状态都跟着走。
pub fn move_to_space(cfg: &mut Config, id: &str, space_id: &str) -> Result<Project> {
    if cfg.space(space_id).is_none() {
        bail!("Space not found: {space_id}" | "空间不存在：{space_id}");
    }
    let Some(cur) = cfg.project(id) else {
        bail!("Project not found: {id}" | "项目不存在：{id}");
    };
    if cur.space_id == space_id {
        return Ok(cur.clone());
    }
    // 目标空间里可能已有同名工程，换个序号
    let unique = dedupe_name(cfg, space_id, &cur.name.clone(), Some(id));
    match cfg.project_mut(id) {
        None => bail!("Project not found: {id}" | "项目不存在：{id}"),
        Some(p) => {
            p.space_id = space_id.to_string();
            p.name = unique;
            // 分割线是原空间里的分组，带过去只会在新空间的列表里凭空多出一道线
            p.divider = false;
            p.divider_label = None;
            Ok(p.clone())
        }
    }
}

/// 空间内拖拽排序：前端结束拖拽后整体回传该空间的 id 顺序。
///
/// 只重排属于该空间的工程，且它们在全局列表里占的槽位不变 ——
/// 于是别的空间的相对顺序不会被这次拖拽扰动。
/// 漏传的 id 追加在该空间尾部（防止前端 bug 导致工程消失）。
pub fn reorder(cfg: &mut Config, space_id: &str, ids: &[String]) -> Result<()> {
    let mut rest: Vec<Project> = cfg
        .projects
        .iter()
        .filter(|p| p.space_id == space_id)
        .cloned()
        .collect();
    let mut ordered: Vec<Project> = Vec::with_capacity(rest.len());
    for id in ids {
        if let Some(pos) = rest.iter().position(|p| &p.id == id) {
            ordered.push(rest.remove(pos));
        }
    }
    ordered.extend(rest);

    let mut it = ordered.into_iter();
    for slot in cfg.projects.iter_mut() {
        if slot.space_id == space_id {
            if let Some(next) = it.next() {
                *slot = next;
            }
        }
    }
    Ok(())
}

/// 栏 1 拖动排序后一个工程的位置与分组标记。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderItem {
    pub id: String,
    pub divider: bool,
    #[serde(default)]
    pub label: Option<String>,
}

/// 栏 1 拖动排序：顺序与分组标记一起回传、一起落盘。
///
/// 分组标题停在原位、跟着位置走，而不是跟着被拖的工程走 —— 组内调换顺序时标题不该被带跑。
/// 于是一次拖动可能改好几个工程的标记，拆成多次 IPC 中途失败就会留下半套分组。
/// 不属于该空间的 id 一律不碰，与 `reorder` 的边界一致。
pub fn arrange(cfg: &mut Config, space_id: &str, items: &[OrderItem]) -> Result<()> {
    let ids: Vec<String> = items.iter().map(|it| it.id.clone()).collect();
    reorder(cfg, space_id, &ids)?;
    for it in items {
        let ours = cfg.project(&it.id).is_some_and(|p| p.space_id == space_id);
        if ours {
            set_divider(cfg, &it.id, it.divider, it.label.as_deref())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::OpenTab;
    use crate::space;

    fn tab(pid: &str, rel: &str) -> OpenTab {
        OpenTab {
            project_id: pid.into(),
            rel: rel.into(),
            title: String::new(),
            preview: false,
            memory: false,
        }
    }

    fn proj(cfg: &mut Config, space_id: &str, id: &str) {
        cfg.projects.push(Project {
            id: id.into(),
            space_id: space_id.into(),
            name: id.into(),
            path: PathBuf::from(format!("/tmp/{id}")),
            exclude_dirs: vec![],
            color: String::new(),
            divider: false,
            divider_label: None,
            added_at: 0,
        });
    }

    #[test]
    fn infer_name_strips_generic_docs_dir() {
        assert_eq!(infer_name(Path::new("/a/my-note/docs")), "my-note");
        assert_eq!(infer_name(Path::new("/a/my-note/Doc")), "my-note");
        assert_eq!(infer_name(Path::new("/a/Research")), "Research");
    }

    #[test]
    fn reorder_keeps_unlisted_projects() {
        let mut cfg = Config::default();
        let s = space::add(&mut cfg, "空间").unwrap();
        for n in ["a", "b", "c"] {
            proj(&mut cfg, &s.id, n);
        }
        // 只报了 c、a，b 应当被保留在尾部而不是丢失
        reorder(&mut cfg, &s.id, &["c".into(), "a".into()]).unwrap();
        let ids: Vec<_> = cfg.projects.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, vec!["c", "a", "b"]);
    }

    #[test]
    fn reorder_does_not_disturb_other_spaces() {
        let mut cfg = Config::default();
        let a = space::add(&mut cfg, "A").unwrap();
        let b = space::add(&mut cfg, "B").unwrap();
        // 交错排列，模拟两个空间的工程混在同一个 Vec 里
        proj(&mut cfg, &a.id, "a1");
        proj(&mut cfg, &b.id, "b1");
        proj(&mut cfg, &a.id, "a2");
        proj(&mut cfg, &b.id, "b2");

        reorder(&mut cfg, &a.id, &["a2".into(), "a1".into()]).unwrap();
        let ids: Vec<_> = cfg.projects.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, vec!["a2", "b1", "a1", "b2"], "B 的槽位不应被挪动");
    }

    #[test]
    fn arrange_moves_group_marks_with_positions() {
        let mut cfg = Config::default();
        let a = space::add(&mut cfg, "A").unwrap();
        let b = space::add(&mut cfg, "B").unwrap();
        for n in ["a1", "a2", "a3"] {
            proj(&mut cfg, &a.id, n);
        }
        proj(&mut cfg, &b.id, "b1");
        set_divider(&mut cfg, "a2", true, Some("后端")).unwrap();

        // a2 拖到最前，「后端」标题留在原位，落到 a3 上
        let item = |id: &str, divider: bool, label: Option<&str>| OrderItem {
            id: id.into(),
            divider,
            label: label.map(str::to_string),
        };
        let items = [
            item("a2", false, None),
            item("a1", false, None),
            item("a3", true, Some("后端")),
            // 别的空间的 id 混进来也不能被改
            item("b1", true, Some("越界")),
        ];
        arrange(&mut cfg, &a.id, &items).unwrap();

        let ids: Vec<_> = cfg.projects.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, vec!["a2", "a1", "a3", "b1"]);
        assert!(!cfg.project("a2").unwrap().divider);
        assert_eq!(
            cfg.project("a3").unwrap().divider_label.as_deref(),
            Some("后端")
        );
        assert!(!cfg.project("b1").unwrap().divider);
    }

    /// 挂父目录会吸收已挂载的子目录；反过来挂子目录则被拒绝。
    /// 开在被吸收的子工程上的标签，要换算成父工程里的路径而不是丢掉。
    #[test]
    fn parent_mount_absorbs_children_and_child_mount_is_rejected() {
        let root = std::env::temp_dir().join(format!("readout-nest-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("docs/api")).unwrap();
        std::fs::create_dir_all(root.join("skill")).unwrap();

        let mut cfg = Config::default();
        let s = space::add(&mut cfg, "S").unwrap();
        let docs = add(&mut cfg, &s.id, root.join("docs").to_str().unwrap(), None).unwrap();
        let skill = add(&mut cfg, &s.id, root.join("skill").to_str().unwrap(), None).unwrap();
        cfg.ui_state.last_project_id = Some(docs.id.clone());
        cfg.ui_state.tabs = vec![tab(&docs.id, "api/x.md"), tab(&skill.id, "SKILL.md")];
        cfg.ui_state.remember_scroll(&docs.id, "api/x.md", 300);
        cfg.ui_state
            .remember_read(&skill.id, "SKILL.md", "done", 100);
        cfg.ui_state.remember_mark(
            &docs.id,
            "api/x.md",
            crate::config::Mark {
                id: "m1".into(),
                line: 3,
                text: "鉴权".into(),
                color: "amber".into(),
                offset: None,
                note: Some("要点".into()),
                created_at: 0,
            },
        );

        // 子目录已在 docs 范围内 → 拒绝
        let err = add(
            &mut cfg,
            &s.id,
            root.join("docs/api").to_str().unwrap(),
            None,
        )
        .unwrap_err();
        assert!(err.to_string().contains("already covered"), "{err}");

        // 挂父目录 → docs 与 skill 都被吸收，现场换算到父工程
        let parent = add(&mut cfg, &s.id, root.to_str().unwrap(), None).unwrap();
        let ids: Vec<_> = cfg.projects.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, vec![parent.id.as_str()]);
        assert!(!ids.contains(&skill.id.as_str()));
        assert_eq!(
            cfg.ui_state.last_project_id.as_deref(),
            Some(parent.id.as_str())
        );
        // 两个子工程名下的标签都换算到父工程，顺序不变
        let tabs: Vec<_> = cfg
            .ui_state
            .tabs
            .iter()
            .map(|t| (t.project_id.as_str(), t.rel.as_str()))
            .collect();
        assert_eq!(
            tabs,
            vec![
                (parent.id.as_str(), "docs/api/x.md"),
                (parent.id.as_str(), "skill/SKILL.md"),
            ]
        );
        // 高亮批注、已读状态、阅读位置也换算到父工程，一条都不能丢
        let ui = &cfg.ui_state;
        assert!(ui.scroll_by_doc[&parent.id].contains(&("docs/api/x.md".into(), 300)));
        assert_eq!(
            ui.read_by_doc[&parent.id]
                .iter()
                .find(|(r, _)| r == "skill/SKILL.md")
                .unwrap()
                .1
                .status,
            "done"
        );
        let marks = &ui.marks_by_doc[&parent.id]
            .iter()
            .find(|(r, _)| r == "docs/api/x.md")
            .unwrap()
            .1;
        assert_eq!(marks[0].note.as_deref(), Some("要点"));
        assert!(!ui.marks_by_doc.contains_key(&docs.id));

        std::fs::remove_dir_all(&root).unwrap();
    }

    /// 老配置里已经存在的嵌套挂载在启动迁移时合并。
    #[test]
    fn merge_nested_keeps_parent_only() {
        let mut cfg = Config::default();
        let s = space::add(&mut cfg, "S").unwrap();
        proj(&mut cfg, &s.id, "a");
        cfg.projects.last_mut().unwrap().path = PathBuf::from("/tmp/x");
        proj(&mut cfg, &s.id, "b");
        cfg.projects.last_mut().unwrap().path = PathBuf::from("/tmp/x/docs");
        proj(&mut cfg, &s.id, "c");
        cfg.projects.last_mut().unwrap().path = PathBuf::from("/tmp/y");

        assert!(merge_nested(&mut cfg));
        let ids: Vec<_> = cfg.projects.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, vec!["a", "c"]);
        assert!(!merge_nested(&mut cfg), "第二次应无事可做");
    }

    #[test]
    fn same_name_allowed_across_spaces() {
        let mut cfg = Config::default();
        let a = space::add(&mut cfg, "A").unwrap();
        let b = space::add(&mut cfg, "B").unwrap();
        proj(&mut cfg, &a.id, "文档");
        proj(&mut cfg, &b.id, "别的");

        // 跨空间同名不该被加序号
        let moved = rename(&mut cfg, "别的", "文档").unwrap();
        assert_eq!(moved.name, "文档");

        // 移到 A 之后与既有的「文档」冲突，才加序号
        let moved = move_to_space(&mut cfg, "别的", &a.id).unwrap();
        assert_eq!(moved.name, "文档 2");
        assert_eq!(moved.space_id, a.id);
    }

    #[test]
    fn divider_stays_in_its_space() {
        let mut cfg = Config::default();
        let a = space::add(&mut cfg, "A").unwrap();
        let b = space::add(&mut cfg, "B").unwrap();
        proj(&mut cfg, &a.id, "p");

        let p = set_divider(&mut cfg, "p", true, Some("  后端 ")).unwrap();
        assert!(p.divider);
        assert_eq!(p.divider_label.as_deref(), Some("后端"));
        // 留空 = 无名分组，只画线
        assert_eq!(
            set_divider(&mut cfg, "p", true, Some("  "))
                .unwrap()
                .divider_label,
            None
        );
        // 去掉分组时名字跟着清掉
        set_divider(&mut cfg, "p", true, Some("后端")).unwrap();
        assert_eq!(
            set_divider(&mut cfg, "p", false, Some("后端"))
                .unwrap()
                .divider_label,
            None
        );
        assert!(set_divider(&mut cfg, "不存在", true, None).is_err());

        // 换空间后分组不再成立，线和名字都不跟过去
        set_divider(&mut cfg, "p", true, Some("后端")).unwrap();
        let moved = move_to_space(&mut cfg, "p", &b.id).unwrap();
        assert!(!moved.divider);
        assert_eq!(moved.divider_label, None);
    }
}
