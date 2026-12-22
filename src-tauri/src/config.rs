//! 配置模型与持久化。
//!
//! 配置是 **Rust 侧独占的真源**：前端拿到的永远是 `config_get()` 的快照，
//! 任何修改都必须走命令回到这里落盘。理由是扫描 / 校验全在 Rust，
//! 若让前端持有真源（比如 tauri-plugin-store），两边会漂移。
//!
//! 落盘用「写临时文件 + rename」保证原子性 —— 应用崩溃不会留下半截 JSON
//! 而导致下次启动丢掉全部项目。

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::Result;

/// v1 → v2：引入「空间」层级，工程从全局扁平列表变成空间的下级。
/// v2 → v3：给「工程总览」页加过一批字段。那个功能后来整体删了，版本号留在 3 ——
/// 用户的配置里已经写着 3，回退没有意义。
/// 老配置里的多余字段会被 serde 静默忽略，无需写迁移。
pub const CONFIG_VERSION: u32 = 3;

/// 迁移 v1 配置时收留全部旧工程的空间。id 写死而不是随机生成 ——
/// 迁移结果若因写盘失败没落地，下次启动要能得出同一个 id，
/// 否则 `uiState.lastSpaceId` 每次都指向一个不存在的空间。
pub const DEFAULT_SPACE_ID: &str = "s_default";

/// 改名前（docspace）的应用标识。配置目录按标识命名，换了标识旧目录就再也读不到。
pub const LEGACY_IDENTIFIER: &str = "com.cinson.docspace";

/// 新配置目录还没有配置、旧目录有时，把旧目录整份复制过来，返回是否搬了。
///
/// 复制而不是 rename：旧版本的包可能还会被打开，搬走会让它以为是首次启动。
/// config.json 最后才复制，它在不在就是「搬完没有」—— 中途失败下次启动会重来。
pub fn adopt_legacy_dir(dir: &Path, legacy: &Path) -> std::io::Result<bool> {
    let cfg = legacy.join("config.json");
    if dir.join("config.json").exists() || !cfg.is_file() {
        return Ok(false);
    }
    copy_tree(legacy, dir, Some(&cfg))?;
    std::fs::copy(&cfg, dir.join("config.json"))?;
    Ok(true)
}

fn copy_tree(from: &Path, to: &Path, skip: Option<&Path>) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let src = entry.path();
        if Some(src.as_path()) == skip {
            continue;
        }
        let dst = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_tree(&src, &dst, None)?;
        } else {
            std::fs::copy(&src, &dst)?;
        }
    }
    Ok(())
}

/// 默认排除目录。这些目录里的 .md 是第三方包的 README 或构建残留，
/// 不是用户想读的文档。（`.` 开头的隐藏目录由扫描器统一处理，不在此列举。）
pub const DEFAULT_EXCLUDE_DIRS: &[&str] = &[
    // 包管理器
    "node_modules",
    "bower_components",
    "jspm_packages",
    "vendor",
    "site-packages",
    "__pycache__",
    "venv",
    "Pods",
    "Carthage",
    // 构建产物
    "dist",
    "build",
    "out",
    "target",
    // 测试 / 覆盖率
    "coverage",
    "htmlcov",
];

/// 一个空间：一组相关工程的容器，也是阅读时的「当前上下文」
/// （栏 1 只列当前空间的工程，⌘K 默认只搜当前空间）。
///
/// 空间自身不含任何路径 —— 它纯粹是组织概念，删空间不会碰磁盘上的任何文件。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Space {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub created_at: i64,
}

/// 一个挂载的工程。
///
/// `id` 与 `name` 分离是关键：重命名工程或改路径后，
/// 栏 2 的折叠状态、上次阅读位置都按 id 索引，不会丢。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    /// 所属空间。一个工程只属于一个空间 —— 严格树形，
    /// 于是「删空间」「列出空间内工程」都不需要维护反向引用。
    #[serde(default)]
    pub space_id: String,
    pub name: String,
    pub path: PathBuf,
    /// 项目级追加排除目录，与全局 settings.exclude_dirs 取并集。
    #[serde(default)]
    pub exclude_dirs: Vec<String>,
    /// 工程强调色色名（red / orange / yellow / green / blue / purple / pink / gray，与前端 `SPACE_COLORS` 对应）。
    /// 空串 = 用默认色。
    #[serde(default)]
    pub color: String,
    /// 栏 1 里这个工程上方画一条分割线，用来把一个空间里的工程分成几组。
    /// 记在工程上而不是另存一份「分割线位置」：拖动排序时线跟着它下面的工程走，不用另外对齐下标。
    #[serde(default)]
    pub divider: bool,
    /// 分组名。只在 `divider` 为真时有意义；None = 无名分组，只画线。
    /// 第一个工程上方不画线（列表顶上用不着分隔），但有名字时照样显示 —— 名字是文字不是线。
    #[serde(default)]
    pub divider_label: Option<String>,
    #[serde(default)]
    pub added_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// system | light | dark
    pub theme: String,
    /// 界面语言：system | en | zh-CN。见 `i18n.rs`。
    pub language: String,
    pub exclude_dirs: Vec<String>,
    /// 默认 false：很多工程把生成的 docs/ 写进了 .gitignore，
    /// 尊重 gitignore 会直接漏掉用户最想看的文档。
    pub use_gitignore: bool,
    /// tree | flat
    pub default_list_mode: String,
    pub font_size: u32,
    pub content_width: u32,
    /// 「在编辑器中打开」用哪个编辑器：`code` / `cursor` / `zed` / `subl` 这类
    /// 命令行名，或任意可执行命令；空串 = 交给系统默认应用。
    /// 读文档发现写错了要能立刻去改，这是阅读闭环的最后一跳。
    pub editor: String,
    /// agent 记忆从哪些来源读。
    pub memory: MemorySettings,
    /// 「复制给 agent」写哪种路径：`absolute`（默认）| `repo`（相对仓库根）。见 `refpath.rs`。
    pub ref_path: String,
}

/// 记忆区的设置。整组放一个子结构，前端整份读、整份写。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MemorySettings {
    /// 扫描哪些 agent：claude | codex | opencode | gemini | cursor。
    /// 除 claude 外目前只认仓库里的说明文件。
    pub agents: Vec<String>,
    /// 挂父目录时，子目录里跑过 agent 的记忆归到这个工程下
    pub sub_dirs: bool,
    /// 是否包含 `.claude/worktrees/*` 的记忆
    pub worktrees: bool,
    /// 列表里是否列出 MEMORY.md 本身
    pub show_index: bool,
    /// 用户指定的 Claude Code 配置目录（相当于 `CLAUDE_CONFIG_DIR`），None = 按环境变量 / 默认。
    /// 从 Dock 启动的 GUI 进程拿不到 shell 里的环境变量，账号切换工具又是每个会话临时注入，
    /// Readout 推断不出「当前」是哪一套，只能让用户指定一次。
    /// 只经 Rust 侧的选择框写入（`memory_claude_dir_pick`），`settings_patch` 不改它。
    pub claude_dir: Option<PathBuf>,
}

impl Default for MemorySettings {
    fn default() -> Self {
        Self {
            agents: vec!["claude".into(), "codex".into()],
            sub_dirs: true,
            worktrees: false,
            show_index: true,
            claude_dir: None,
        }
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "system".into(),
            language: "system".into(),
            exclude_dirs: DEFAULT_EXCLUDE_DIRS.iter().map(|s| s.to_string()).collect(),
            use_gitignore: false,
            default_list_mode: "tree".into(),
            font_size: 15,
            content_width: 860,
            editor: String::new(),
            memory: MemorySettings::default(),
            ref_path: "absolute".into(),
        }
    }
}

/// 关窗时的现场，下次启动恢复。纯 UI 状态，前端主动上报。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UiState {
    pub last_space_id: Option<String>,
    pub last_project_id: Option<String>,
    /// 多标签之前只记「上次读的那一篇」。只读不写：`Config::migrate` 把它转成一个标签后
    /// 就不再落盘，留着这个字段只为读懂老配置。
    #[serde(skip_serializing)]
    pub last_doc_rel: Option<String>,
    /// 打开的标签页，按标签栏顺序。临时查看的文档不在其中 —— 它的根只在本次进程里有效。
    pub tabs: Vec<OpenTab>,
    /// 激活的是第几个标签。标签被清掉导致越界时由前端夹回范围内。
    pub active_tab: usize,
    /// 左侧两栏（工程 / 文档）是否收起。
    pub sidebar_collapsed: bool,
    /// projectId -> "tree" | "flat"
    pub list_mode_by_project: HashMap<String, String>,
    /// projectId -> 展开的目录相对路径
    pub expanded_dirs: HashMap<String, Vec<String>>,
    /// [栏1 宽, 栏2 宽]
    pub column_widths: Vec<u32>,
    /// 右侧目录/标注栏宽。老配置没有，反序列化时为 None，前端回落到默认。
    #[serde(default)]
    pub toc_w: Option<u32>,
    /// projectId -> (rel -> 上次的滚动位置 px)。
    /// 几千行的设计文档从头翻到上次读的地方是真实的痛，值得为它落盘。
    /// 每个工程最多留 `SCROLL_KEEP` 条，超出就丢最早写入的。
    pub scroll_by_doc: HashMap<String, Vec<(String, u32)>>,
    /// projectId -> (rel, marks)。与 scroll_by_doc 同构。
    #[serde(default)]
    pub marks_by_doc: HashMap<String, Vec<(String, Vec<Mark>)>>,
    /// projectId -> (rel, ReadState)。与 scroll_by_doc 同构。
    #[serde(default)]
    pub read_by_doc: HashMap<String, Vec<(String, ReadState)>>,
    /// 上次导出 PDF 存到的目录。保存框下次从这里开，连着导几篇不用每次重新找位置。
    #[serde(default)]
    pub export_dir: Option<PathBuf>,
    /// 工程列表是否钉成常驻的栏 1。默认不钉：切工程是低频动作，
    /// 走栏 2 顶部的切换器（⌘O）就够，常驻一列等于永久让出正文的宽度。
    #[serde(default)]
    pub rail_pinned: bool,
    /// 右侧目录 / 标注栏是否被手动收起（⌥⌘B）。
    #[serde(default)]
    pub toc_hidden: bool,
    /// 栏 2 是否停在「全部工程」：当前空间所有工程的文档按修改时间合在一起。
    #[serde(default)]
    pub space_all: bool,
    /// 最近切到过的工程 id，最近的在前。切换器把它们置顶。
    #[serde(default)]
    pub recent_projects: Vec<String>,
}

/// 一个打开的标签页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenTab {
    pub project_id: String,
    pub rel: String,
    /// 上次读到的标题。重启后不必逐篇读盘就能画出整条标签栏。
    #[serde(default)]
    pub title: String,
    /// 预览标签：下一次单击打开别的文档会替换它。
    #[serde(default)]
    pub preview: bool,
    /// 记忆标签：rel 是记忆的 key，不是工程内路径。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub memory: bool,
}

/// 一条高亮(可带批注)。锚点用块行号 + 文本片段,不存 DOM 节点引用 ——
/// 文档被外部改动后 DOM 重建,旧的节点引用全废。行号只是「先去哪个块找」的提示,
/// 上方插了几行它就漂了,真正的锚是文本:块内找不到会退到全文按文本找。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mark {
    pub id: String,
    /// 源文件行号(react-markdown 块的 data-line)
    pub line: u32,
    /// 被选中的原文。重建 Range 时在块内按归一化后的文本重新定位。
    pub text: String,
    /// 选区起点在块文本里的字符偏移。同一段里出现两次相同文字时,靠它选离原位最近的那处;
    /// 老数据没有这个字段,则取第一处。
    #[serde(default)]
    pub offset: Option<u32>,
    /// 色名，取值见 `marks::COLORS`，默认 "amber"。
    pub color: String,
    /// 批注,可选。None = 无批注。
    #[serde(default)]
    pub note: Option<String>,
    pub created_at: i64,
}

/// 一篇文档的已读状态。状态机:打开 → reading,滚到底 → done,从未打开 → 不在 map 里。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadState {
    /// "reading" | "done"
    pub status: String,
    /// 0-100
    pub percent: u8,
    pub updated_at: i64,
}

/// 每个工程保留的阅读位置条数上限。
pub const SCROLL_KEEP: usize = 300;
/// 每篇文档保留的高亮条数上限。
pub const MARK_KEEP: usize = 200;
/// 每工程保留的已读记录上限。
pub const READ_KEEP: usize = 300;

impl UiState {
    /// 记一篇文档的滚动位置。同一篇更新则移到末尾，超出上限丢最旧的。
    pub fn remember_scroll(&mut self, project_id: &str, rel: &str, top: u32) {
        let list = self
            .scroll_by_doc
            .entry(project_id.to_string())
            .or_default();
        list.retain(|(r, _)| r != rel);
        list.push((rel.to_string(), top));
        if list.len() > SCROLL_KEEP {
            let drop = list.len() - SCROLL_KEEP;
            list.drain(..drop);
        }
    }

    /// 记一条高亮。同 id 更新,超出 MARK_KEEP 丢最旧。
    pub fn remember_mark(&mut self, project_id: &str, rel: &str, mark: Mark) {
        let list = self.marks_by_doc.entry(project_id.to_string()).or_default();
        if let Some((_, ms)) = list.iter_mut().find(|(r, _)| r == rel) {
            ms.retain(|m| m.id != mark.id);
            ms.push(mark.clone());
            if ms.len() > MARK_KEEP {
                let drop = ms.len() - MARK_KEEP;
                ms.drain(..drop);
            }
            return;
        }
        list.push((rel.to_string(), vec![mark]));
    }

    /// 改某条高亮的颜色与批注。全量覆盖:None = 清空批注。
    pub fn update_mark(
        &mut self,
        project_id: &str,
        rel: &str,
        id: &str,
        color: &str,
        note: Option<String>,
    ) {
        if let Some(list) = self.marks_by_doc.get_mut(project_id) {
            if let Some((_, ms)) = list.iter_mut().find(|(r, _)| r == rel) {
                if let Some(m) = ms.iter_mut().find(|m| m.id == id) {
                    m.color = color.to_string();
                    m.note = note;
                }
            }
        }
    }

    /// 删一条高亮。
    pub fn remove_mark(&mut self, project_id: &str, rel: &str, id: &str) {
        if let Some(list) = self.marks_by_doc.get_mut(project_id) {
            if let Some((_, ms)) = list.iter_mut().find(|(r, _)| r == rel) {
                ms.retain(|m| m.id != id);
            }
        }
    }

    /// 记已读状态。done 不回退。
    pub fn remember_read(&mut self, project_id: &str, rel: &str, status: &str, percent: u8) {
        let list = self.read_by_doc.entry(project_id.to_string()).or_default();
        let cur = list.iter().find(|(r, _)| r == rel).map(|(_, s)| s.clone());
        // done 不回退：已读完是事实
        if cur.as_ref().is_some_and(|s| s.status == "done") && status != "done" {
            return;
        }
        list.retain(|(r, _)| r != rel);
        list.push((
            rel.to_string(),
            ReadState {
                status: status.to_string(),
                percent,
                updated_at: now_ts(),
            },
        ));
        if list.len() > READ_KEEP {
            let drop = list.len() - READ_KEEP;
            list.drain(..drop);
        }
    }

    /// 子工程被父目录吸收时,把它名下的阅读位置 / 高亮 / 已读状态换算到父工程。
    /// `prefix` 是子目录相对父目录的路径(可为空)。父工程里已有同一篇的记录则以父为准,
    /// 高亮按 id 合并 —— 吸收是整理挂载,不该让用户丢掉任何一条批注。
    pub fn rehome_docs(&mut self, from: &str, to: &str, prefix: &str) {
        let join = |rel: &str| {
            if prefix.is_empty() {
                rel.to_string()
            } else {
                format!("{prefix}/{rel}")
            }
        };
        if let Some(list) = self.scroll_by_doc.remove(from) {
            let dst = self.scroll_by_doc.entry(to.to_string()).or_default();
            for (rel, top) in list {
                let rel = join(&rel);
                if !dst.iter().any(|(r, _)| *r == rel) {
                    dst.push((rel, top));
                }
            }
        }
        if let Some(list) = self.read_by_doc.remove(from) {
            let dst = self.read_by_doc.entry(to.to_string()).or_default();
            for (rel, st) in list {
                let rel = join(&rel);
                if !dst.iter().any(|(r, _)| *r == rel) {
                    dst.push((rel, st));
                }
            }
        }
        if let Some(list) = self.marks_by_doc.remove(from) {
            let dst = self.marks_by_doc.entry(to.to_string()).or_default();
            for (rel, marks) in list {
                let rel = join(&rel);
                if let Some((_, ms)) = dst.iter_mut().find(|(r, _)| *r == rel) {
                    for m in marks {
                        if !ms.iter().any(|x| x.id == m.id) {
                            ms.push(m);
                        }
                    }
                } else {
                    dst.push((rel, marks));
                }
            }
        }
    }

    /// 某工程被移除时把它的阅读位置一起清掉，别让配置文件无限长。
    pub fn forget_project(&mut self, project_id: &str) {
        self.scroll_by_doc.remove(project_id);
        self.marks_by_doc.remove(project_id);
        self.read_by_doc.remove(project_id);
        self.expanded_dirs.remove(project_id);
        self.list_mode_by_project.remove(project_id);
        self.tabs.retain(|t| t.project_id != project_id);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub version: u32,
    #[serde(default)]
    pub spaces: Vec<Space>,
    #[serde(default)]
    pub projects: Vec<Project>,
    #[serde(default)]
    pub settings: Settings,
    #[serde(default)]
    pub ui_state: UiState,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            version: CONFIG_VERSION,
            spaces: Vec::new(),
            projects: Vec::new(),
            settings: Settings::default(),
            ui_state: UiState::default(),
        }
    }
}

impl Config {
    /// 读配置。文件不存在 → 返回默认配置（首次启动）。
    /// 文件损坏 → 备份成 `config.json.bak` 后返回默认配置，
    /// 宁可让用户重新添加项目，也不要卡在启动失败。
    ///
    /// 读到的老版本配置在这里就地升级并立刻回写：调用方拿到的永远是
    /// 已规范化的配置，不必各自判断「这份配置有没有空间」。
    pub fn load(path: &Path) -> Config {
        // 首次启动与配置损坏也要走一遍 migrate：它保证至少有一个空间
        let mut cfg = match std::fs::read_to_string(path) {
            Err(_) => Config::default(),
            Ok(raw) => match serde_json::from_str::<Config>(&raw) {
                Ok(cfg) => cfg,
                Err(e) => {
                    eprintln!("[readout] config is corrupted ({e}); backed up as config.json.bak");
                    let _ = std::fs::rename(path, path.with_extension("json.bak"));
                    Config::default()
                }
            },
        };
        if cfg.migrate() {
            // 写失败不致命：默认空间 id 是固定值，下次启动会迁移出同样的结果
            let _ = cfg.save(path);
        }
        cfg
    }

    /// 把老版本配置升级到当前版本，返回是否真的改了东西。
    ///
    /// v1 没有空间概念，所有工程平铺在 `projects` 里；升级方式是建一个默认空间
    /// 把它们全部收进去，而不是让用户重新挂载一遍。
    /// 同时兜底修复「工程的 spaceId 指向已不存在的空间」这种脏数据。
    ///
    /// 空间表为空时（首次启动）同样补上默认空间：新用户第一步应该是添加工程，
    /// 而不是先弄懂「空间」再建一个。配合 `space::remove` 不许删最后一个，前端永远有当前空间。
    pub fn migrate(&mut self) -> bool {
        let mut changed = false;

        let known: HashSet<&str> = self.spaces.iter().map(|s| s.id.as_str()).collect();
        let has_orphan = self
            .projects
            .iter()
            .any(|p| !known.contains(p.space_id.as_str()));

        if has_orphan || self.spaces.is_empty() {
            if !self.spaces.iter().any(|s| s.id == DEFAULT_SPACE_ID) {
                self.spaces.insert(
                    0,
                    Space {
                        id: DEFAULT_SPACE_ID.into(),
                        name: crate::l10n!("My space" | "我的空间"),
                        created_at: now_ts(),
                    },
                );
            }
            let known: HashSet<String> = self.spaces.iter().map(|s| s.id.clone()).collect();
            for p in &mut self.projects {
                if !known.contains(&p.space_id) {
                    p.space_id = DEFAULT_SPACE_ID.into();
                }
            }
            changed = true;
        }

        // 多标签之前的「上次读的那一篇」转成一个标签。必须在合并嵌套挂载之前做：
        // 合并会把子工程名下的标签换算到父工程，晚了这一篇就跟着子工程一起被清掉。
        if let Some(rel) = self.ui_state.last_doc_rel.take() {
            if self.ui_state.tabs.is_empty() {
                if let Some(pid) = self.ui_state.last_project_id.clone() {
                    self.ui_state.tabs.push(OpenTab {
                        project_id: pid,
                        rel,
                        title: String::new(),
                        preview: false,
                        memory: false,
                    });
                }
            }
            changed = true;
        }

        // Windows：早先用 std 的 canonicalize 存下了 `\\?\C:\...` 这种 verbatim 路径，
        // 复制路径、编辑器、记忆目录的路径编码都被它带歪。还原成普通路径（见 `scan::resolve_in_root`）。
        // 必须在合并嵌套挂载之前：那一步按路径前缀比较，两种写法混着会认不出父子关系
        for p in &mut self.projects {
            let plain = dunce::simplified(&p.path);
            if plain != p.path.as_path() {
                p.path = plain.to_path_buf();
                changed = true;
            }
        }

        // 嵌套挂载合并：父目录挂了，子目录那份就是重复的。
        // 老配置里这种情况很常见（先挂了 `x/docs`，后来又整个挂了 `x`），
        // 留着会让同一批文件被扫描两次、搜索结果出现两份。
        if crate::project::merge_nested(self) {
            changed = true;
        }

        if self.version != CONFIG_VERSION {
            self.version = CONFIG_VERSION;
            changed = true;
        }
        changed
    }

    /// 原子落盘：先写同目录下的 .tmp，再 rename 覆盖。
    /// 同目录是必要条件 —— 跨设备 rename 不是原子操作。
    pub fn save(&self, path: &Path) -> Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_string_pretty(self)?)?;
        std::fs::rename(&tmp, path)?;
        Ok(())
    }

    pub fn space(&self, id: &str) -> Option<&Space> {
        self.spaces.iter().find(|s| s.id == id)
    }

    pub fn space_mut(&mut self, id: &str) -> Option<&mut Space> {
        self.spaces.iter_mut().find(|s| s.id == id)
    }

    pub fn project(&self, id: &str) -> Option<&Project> {
        self.projects.iter().find(|p| p.id == id)
    }

    pub fn project_mut(&mut self, id: &str) -> Option<&mut Project> {
        self.projects.iter_mut().find(|p| p.id == id)
    }

    /// 某空间下的工程，保持全局列表里的相对顺序。
    pub fn projects_in(&self, space_id: &str) -> Vec<&Project> {
        self.projects
            .iter()
            .filter(|p| p.space_id == space_id)
            .collect()
    }

    /// 某项目实际生效的排除目录 = 全局 ∪ 项目级。
    pub fn effective_excludes(&self, id: &str) -> Vec<String> {
        let mut v = self.settings.exclude_dirs.clone();
        if let Some(p) = self.project(id) {
            v.extend(p.exclude_dirs.iter().cloned());
        }
        v
    }
}

/// 当前 unix 秒。配置里的时间戳统一用它。
/// 用户家目录。Windows 上通常没有 `HOME`，只认它的话 `~` 展开与默认的 `~/.claude`
/// 在那边全部落空，所以退到 `USERPROFILE`。
pub fn home_dir() -> Option<PathBuf> {
    ["HOME", "USERPROFILE"]
        .into_iter()
        .filter_map(std::env::var_os)
        .find(|v| !v.is_empty())
        .map(PathBuf::from)
}

pub fn now_ts() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 老版本在 Windows 上存下了 verbatim 路径，启动时要还原成普通路径并回写。
    /// 只在 Windows 上有意义（dunce::simplified 在别的平台上原样返回），CI 不跑，留给本地 Windows 验证。
    #[cfg(windows)]
    #[test]
    fn migrate_strips_verbatim_prefix() {
        let mut cfg = Config::default();
        cfg.migrate();
        let space = cfg.spaces[0].id.clone();
        cfg.projects.push(Project {
            id: "p1".into(),
            space_id: space,
            name: "文档".into(),
            path: PathBuf::from(r"\\?\C:\Users\me\docs"),
            exclude_dirs: vec![],
            color: String::new(),
            divider: false,
            divider_label: None,
            added_at: 0,
        });
        assert!(cfg.migrate());
        assert_eq!(cfg.projects[0].path, PathBuf::from(r"C:\Users\me\docs"));
        assert!(!cfg.migrate(), "第二次不该再有改动");
    }

    #[test]
    fn adopts_legacy_dir_once_and_never_overwrites() {
        let base = std::env::temp_dir().join(format!("readout-adopt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (legacy, dir) = (base.join(LEGACY_IDENTIFIER), base.join("cn.cinson.readout"));
        std::fs::create_dir_all(legacy.join("memory")).unwrap();
        std::fs::write(legacy.join("config.json"), "旧").unwrap();
        std::fs::write(legacy.join("memory/p1.json"), "快照").unwrap();

        assert!(adopt_legacy_dir(&dir, &legacy).unwrap());
        assert_eq!(
            std::fs::read_to_string(dir.join("config.json")).unwrap(),
            "旧"
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("memory/p1.json")).unwrap(),
            "快照"
        );
        assert!(legacy.join("config.json").exists(), "旧目录应原样保留");

        // 新目录已有配置：不能拿旧的盖掉
        std::fs::write(dir.join("config.json"), "新").unwrap();
        assert!(!adopt_legacy_dir(&dir, &legacy).unwrap());
        assert_eq!(
            std::fs::read_to_string(dir.join("config.json")).unwrap(),
            "新"
        );

        // 没有旧目录：什么都不做
        let fresh = base.join("fresh");
        assert!(!adopt_legacy_dir(&fresh, &base.join("missing")).unwrap());
        assert!(!fresh.exists());

        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn mark_remember_update_remove_and_cap() {
        let mut ui = UiState::default();
        let pid = "p1";
        let rel = "a.md";
        // 加 3 条
        for i in 0..3 {
            let m = Mark {
                id: format!("m{i}"),
                line: 10 + i,
                text: format!("文{i}"),
                color: "amber".into(),
                offset: None,
                note: None,
                created_at: 0,
            };
            ui.remember_mark(pid, rel, m);
        }
        // 取出:应有 3 条
        let list = ui.marks_by_doc.get(pid).unwrap();
        let ms = list.iter().find(|(r, _)| r == rel).unwrap().1.clone();
        assert_eq!(ms.len(), 3);
        // update 改批注
        ui.update_mark(pid, rel, "m1", "amber", Some("批注".into()));
        let ms = ui
            .marks_by_doc
            .get(pid)
            .unwrap()
            .iter()
            .find(|(r, _)| r == rel)
            .unwrap()
            .1
            .clone();
        assert_eq!(
            ms.iter().find(|m| m.id == "m1").unwrap().note.as_deref(),
            Some("批注")
        );
        // remove
        ui.remove_mark(pid, rel, "m0");
        let ms = ui
            .marks_by_doc
            .get(pid)
            .unwrap()
            .iter()
            .find(|(r, _)| r == rel)
            .unwrap()
            .1
            .clone();
        assert_eq!(ms.len(), 2);
        assert!(ms.iter().all(|m| m.id != "m0"));
        // 上限:加 MARK_KEEP+5 条不同 id
        for i in 0..(MARK_KEEP + 5) as u32 {
            let m = Mark {
                id: format!("x{i}"),
                line: i,
                text: format!("x{i}"),
                color: "amber".into(),
                offset: None,
                note: None,
                created_at: i as i64,
            };
            ui.remember_mark(pid, rel, m);
        }
        let ms = ui
            .marks_by_doc
            .get(pid)
            .unwrap()
            .iter()
            .find(|(r, _)| r == rel)
            .unwrap()
            .1
            .clone();
        assert_eq!(ms.len(), MARK_KEEP);
        // 丢的是最早的:最后一条 id 应是 x{MARK_KEEP+4}
        assert_eq!(ms.last().unwrap().id, format!("x{}", MARK_KEEP + 4));
    }

    #[test]
    fn read_state_done_does_not_regress() {
        let mut ui = UiState::default();
        let pid = "p1";
        let rel = "a.md";
        ui.remember_read(pid, rel, "done", 100);
        // 再传 reading,应被忽略
        ui.remember_read(pid, rel, "reading", 30);
        let s = ui
            .read_by_doc
            .get(pid)
            .unwrap()
            .iter()
            .find(|(r, _)| r == rel)
            .unwrap()
            .1
            .clone();
        assert_eq!(s.status, "done");
        assert_eq!(s.percent, 100);
    }

    #[test]
    fn forget_project_clears_marks_and_read() {
        let mut ui = UiState::default();
        ui.remember_mark(
            "p1",
            "a.md",
            Mark {
                id: "m".into(),
                line: 1,
                text: "t".into(),
                color: "amber".into(),
                offset: None,
                note: None,
                created_at: 0,
            },
        );
        ui.remember_read("p1", "a.md", "reading", 10);
        ui.forget_project("p1");
        assert!(!ui.marks_by_doc.contains_key("p1"));
        assert!(!ui.read_by_doc.contains_key("p1"));
    }

    /// 子工程被吸收时,三张按文档记的表都要换算到父工程,父工程已有的以父为准,高亮按 id 合并。
    #[test]
    fn rehome_docs_moves_and_merges() {
        let mk = |id: &str| Mark {
            id: id.into(),
            line: 1,
            text: "t".into(),
            color: "amber".into(),
            offset: None,
            note: None,
            created_at: 0,
        };
        let mut ui = UiState::default();
        ui.remember_scroll("child", "a.md", 120);
        ui.remember_scroll("child", "b.md", 50);
        ui.remember_read("child", "a.md", "done", 100);
        ui.remember_mark("child", "a.md", mk("m1"));
        ui.remember_mark("child", "a.md", mk("m2"));
        // 父工程里已经有 a.md 的滚动位置与一条同 id 的高亮
        ui.remember_scroll("parent", "docs/a.md", 7);
        ui.remember_mark("parent", "docs/a.md", mk("m1"));

        ui.rehome_docs("child", "parent", "docs");

        assert!(!ui.scroll_by_doc.contains_key("child"));
        assert!(!ui.read_by_doc.contains_key("child"));
        assert!(!ui.marks_by_doc.contains_key("child"));
        let scroll = &ui.scroll_by_doc["parent"];
        assert!(
            scroll.contains(&("docs/a.md".into(), 7)),
            "父工程已有的以父为准"
        );
        assert!(scroll.contains(&("docs/b.md".into(), 50)));
        let read = &ui.read_by_doc["parent"];
        assert_eq!(
            read.iter()
                .find(|(r, _)| r == "docs/a.md")
                .unwrap()
                .1
                .status,
            "done"
        );
        let ms = &ui.marks_by_doc["parent"]
            .iter()
            .find(|(r, _)| r == "docs/a.md")
            .unwrap()
            .1;
        let mut ids: Vec<_> = ms.iter().map(|m| m.id.as_str()).collect();
        ids.sort();
        assert_eq!(ids, vec!["m1", "m2"]);

        // 前缀为空(子目录就是父目录本身,merge_nested 的极端情况)时 rel 不变
        let mut ui = UiState::default();
        ui.remember_scroll("c", "x.md", 1);
        ui.rehome_docs("c", "p", "");
        assert!(ui.scroll_by_doc["p"].contains(&("x.md".into(), 1)));
    }
}
