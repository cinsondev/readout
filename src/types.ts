/** 与 src-tauri 的 serde 模型一一对应（Rust 侧统一 rename_all = "camelCase"）。 */

/** 工程强调色的色名，取自 macOS Finder 标签 8 色。真正的色值只在 tokens.css 里。 */
export type SpaceColor = "red" | "orange" | "yellow" | "green" | "blue" | "purple" | "pink" | "gray";

export const SPACE_COLORS: SpaceColor[] = [
  "red",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
  "gray",
];

/** 一组相关工程的容器，同时也是阅读时的「当前上下文」。 */
export interface Space {
  id: string;
  name: string;
  createdAt: number;
}

export interface Project {
  id: string;
  /** 所属空间。一个工程只属于一个空间。 */
  spaceId: string;
  name: string;
  path: string;
  excludeDirs: string[];
  /** 工程强调色色名；空串 = 用默认色 */
  color: SpaceColor | "";
  /** 栏 1 里这个工程上方画一条分割线，把一个空间里的工程分成几组 */
  divider: boolean;
  /** 分组名，只在 divider 为真时有意义；null = 无名分组，只画线 */
  dividerLabel: string | null;
  addedAt: number;
}

/** 栏 1 拖动排序后一个工程的位置与分组标记，对应 Rust 的 `project::OrderItem` */
export interface ProjectOrder {
  id: string;
  divider: boolean;
  label: string | null;
}

export type ThemeMode = "system" | "light" | "dark";
export type ListMode = "tree" | "flat";

export interface Settings {
  theme: ThemeMode;
  /** 界面语言。生效的是哪个由 Rust 定，见 api.uiLanguage */
  language: LanguageChoice;
  excludeDirs: string[];
  useGitignore: boolean;
  defaultListMode: ListMode;
  fontSize: number;
  contentWidth: number;
  /** 「在编辑器中打开」用的命令名（code / cursor / zed …），空串 = 系统默认应用 */
  editor: string;
  /** agent 记忆从哪些来源读 */
  memory: MemorySettings;
  /** 「复制给 agent」写哪种路径 */
  refPath: RefPathForm;
}

export type LanguageChoice = "system" | "en" | "zh-CN";

/** absolute = 绝对路径（默认）；repo = 相对仓库根，找不到仓库时仍给绝对路径 */
export type RefPathForm = "absolute" | "repo";

/** 记忆区设置，对应 Rust 的 `MemorySettings`。整份读、整份写。 */
export interface MemorySettings {
  /** claude | codex | opencode | gemini | cursor */
  agents: string[];
  /** 挂父目录时，子目录里的记忆归到这个工程下 */
  subDirs: boolean;
  worktrees: boolean;
  /** 列表里列出 MEMORY.md 本身 */
  showIndex: boolean;
  /** 指定的 Claude Code 配置目录，只用于展示；只能经 memoryClaudeDirPick 改，settingsPatch 会忽略它 */
  claudeDir: string | null;
}

/** 生效的 Claude Code 配置目录。优先级：设置里指定 > 进程环境的 CLAUDE_CONFIG_DIR > ~/.claude */
export interface ClaudeHome {
  /** 展示用，家目录缩成 ~ */
  dir: string;
  source: "custom" | "env" | "default";
}

/**
 * 与 Rust 的 `DEFAULT_EXCLUDE_DIRS` 保持一致，只给设置面板的「恢复默认」用。
 * 真正生效的规则在 Rust；这里改了不会影响扫描，只影响按钮填回去的内容。
 */
export const DEFAULT_EXCLUDE_DIRS = [
  "node_modules",
  "bower_components",
  "jspm_packages",
  "vendor",
  "site-packages",
  "__pycache__",
  "venv",
  "Pods",
  "Carthage",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  "htmlcov",
];

/** 落盘的标签页。临时查看的文档不落盘 —— 它的根只在本次进程里有效。 */
export interface OpenTab {
  projectId: string;
  rel: string;
  title: string;
  preview: boolean;
  /** 记忆标签：rel 是记忆 key */
  memory?: boolean;
}

/** 一条高亮(可带批注)。锚点用块行号 + 文本片段,不存 DOM 引用。 */
export interface Mark {
  id: string;
  /** 源文件行号(react-markdown 块的 data-line) */
  line: number;
  /** 被选中的原文 */
  text: string;
  /** 选区起点在块文本里的字符偏移；同段重复文字时据此选最近的一处。老数据没有。 */
  offset?: number | null;
  /** 色名,默认 "amber" */
  color: string;
  /** 批注;null/undefined = 无批注 */
  note?: string | null;
  createdAt: number;
}

/** ⌘K 标注范围的一条结果：标注加上它属于哪篇文档。 */
export interface MarkHit {
  projectId: string;
  projectName: string;
  spaceId: string;
  rel: string;
  title: string;
  mark: Mark;
}

/** 一篇文档的已读状态。 */
export interface ReadState {
  /** "reading" | "done" */
  status: string;
  /** 0-100 */
  percent: number;
  updatedAt: number;
}

export interface UiState {
  lastSpaceId: string | null;
  lastProjectId: string | null;
  tabs: OpenTab[];
  /** 激活的是第几个标签；越界时由前端夹回范围内 */
  activeTab: number;
  sidebarCollapsed: boolean;
  listModeByProject: Record<string, ListMode>;
  expandedDirs: Record<string, string[]>;
  columnWidths: number[];
  /** 右侧目录/标注栏宽；老配置可能不存在 */
  tocW?: number;
  /** projectId -> [rel, scrollTop][]，每篇文档上次读到的位置 */
  scrollByDoc: Record<string, [string, number][]>;
  /** projectId -> [rel, Mark[]][] */
  marksByDoc: Record<string, [string, Mark[]][]>;
  /** projectId -> [rel, ReadState][] */
  readByDoc: Record<string, [string, ReadState][]>;
  /** 上次导出 PDF 存到的目录（只在 Rust 侧用，保存框从这里开） */
  exportDir?: string | null;
  /** 工程列表钉成常驻栏 1；默认 false，走栏 2 顶部的切换器 */
  railPinned?: boolean;
  /** 右侧目录 / 标注栏被手动收起 */
  tocHidden?: boolean;
  /** 栏 2 停在「全部工程」 */
  spaceAll?: boolean;
  /** 最近切到过的工程，最近的在前 */
  recentProjects?: string[];
}

/** 打印窗口要渲染的那一篇。由 Rust 在建窗口时经 initialization_script 塞进 `window.__READOUT_PRINT__`。 */
export interface PrintSpec {
  projectId: string;
  rel: string;
  /** rel 是记忆 key */
  memory: boolean;
  title: string;
  description: string | null;
}

export interface Config {
  version: number;
  spaces: Space[];
  projects: Project[];
  settings: Settings;
  uiState: UiState;
}

export interface ProjectHealth {
  id: string;
  exists: boolean;
}

/** settings_patch 的入参：每个字段都可选，只覆盖传了的。 */
export interface SettingsPatch {
  language?: LanguageChoice;
  theme?: ThemeMode;
  fontSize?: number;
  contentWidth?: number;
  defaultListMode?: ListMode;
  useGitignore?: boolean;
  excludeDirs?: string[];
  editor?: string;
  memory?: MemorySettings;
  refPath?: RefPathForm;
}

/** space_update 的入参：每个字段都可选，只覆盖传了的。 */
export interface SpacePatch {
  name?: string;
}

/** ui_state_patch 的入参：每个字段都可选，只覆盖传了的。 */
export interface UiPatch {
  lastSpaceId?: string;
  lastProjectId?: string;
  /** [标签列表, 激活的下标]，整份替换 */
  tabs?: [OpenTab[], number];
  sidebarCollapsed?: boolean;
  listMode?: [string, ListMode];
  expandedDirs?: [string, string[]];
  columnWidths?: number[];
  tocW?: number;
  /** [projectId, rel, scrollTop] */
  scrollTop?: [string, string, number];
  railPinned?: boolean;
  tocHidden?: boolean;
  spaceAll?: boolean;
  recentProjects?: string[];
}

// ——— 文档扫描（对应 src-tauri/src/scan.rs）———

export interface DocMeta {
  /** 项目内相对路径，永远用 / 分隔 */
  rel: string;
  title: string;
  mtime: number;
  size: number;
}

export interface DirNode {
  name: string;
  /** 项目内相对路径；空串表示项目根 */
  rel: string;
  dirs: DirNode[];
  files: DocMeta[];
}

export interface ScanResult {
  /** 按 mtime 降序的扁平列表 */
  flat: DocMeta[];
  tree: DirNode;
  entry: string | null;
}

export interface DocContent {
  rel: string;
  /** 与扫描同规则算出的标题，标签页用 */
  title: string;
  text: string;
  mtime: number;
}

// ——— 搜索（对应 src-tauri/src/search.rs）———

/** ⌘K 的搜索范围。空间是默认值 —— 它就是用户当下的工作上下文。 */
export type SearchScope = "space" | "project" | "all";

/** 搜索匹配的字段，三者可多选；默认全选。对应 Rust 侧 `search::Fields`。 */
export interface SearchFields {
  title: boolean;
  body: boolean;
  filename: boolean;
}

export interface SearchHit {
  projectId: string;
  projectName: string;
  rel: string;
  title: string;
  score: number;
  /** 命中所在行（1 起）；0 表示命中的是标题或路径 */
  line: number;
  /** 片段拆三段返回，前端直接拼渲染，避免字节/UTF-16 索引换算 */
  before: string;
  matched: string;
  after: string;
}

// ——— 自动发现文档簇（对应 src-tauri/src/discover.rs）———

/** 一个值得单独挂载的候选目录。 */
export interface Cluster {
  /** 相对被扫目录；空串 = 被扫目录本身 */
  rel: string;
  path: string;
  name: string;
  count: number;
  lastMtime: number;
  /** 路径完全相同的工程已存在 */
  mounted: boolean;
  /** 落在某个已挂载工程的范围内，那个工程已经覆盖了它 */
  covered: boolean;
  /** 已挂载的工程落在这个簇内部，挂它会把那些工程吸收进来 */
  overlaps: boolean;
}

/** 一次发现的结果。truncated = 遍历预算耗尽，候选只反映走到的那部分。 */
export interface Discovery {
  clusters: Cluster[];
  truncated: boolean;
}

/** 同一目录已挂在别的空间：不是失败，可以把那个工程移到当前空间。 */
export interface Elsewhere {
  projectId: string;
  name: string;
  spaceName: string;
  path: string;
}

/** 挂上某个目录会并入的一个已挂载工程。 */
export interface Absorbed {
  id: string;
  name: string;
  spaceId: string;
  spaceName: string;
}

/** 挂上会并入已挂载工程的目录，等用户确认。path 是规范化后的路径，确认时原样传回。 */
export interface PendingAbsorb {
  path: string;
  /** 挂上之后的工程名 */
  name: string;
  absorbs: Absorbed[];
}

/** 批量挂载的结果：逐个独立处理，一个目录挂不上不影响其余。 */
export interface AddManyResult {
  added: Project[];
  /** 挂不上、也没有后续动作可做的。每条形如「skill：路径不存在…」，可直接展示 */
  failed: string[];
  /** 已挂在别的空间，可以移过来 */
  elsewhere: Elsewhere[];
  /** 会并入已挂载的工程，等确认 */
  pending: PendingAbsorb[];
}

// ——— 链接解析（对应 src-tauri/src/links.rs）———

/** 文档里的链接落在哪个已挂载工程。null = 目标不存在或不在任何工程内。 */
export interface LinkTarget {
  projectId: string;
  rel: string;
}

/** 一张图片落在哪。与 Rust `links::Resolved` 对应：区分「不存在」与「在、但不在任何已挂载工程里」。 */
export type AssetResolved =
  | { status: "found"; projectId: string; rel: string }
  | { status: "unmounted" }
  | { status: "missing" };

/**
 * 系统「打开方式」送来的一篇文档。mounted = 落在已挂载工程内，按正常路径打开；
 * external = 不属于任何工程，projectId 是 Rust 侧登记的临时根，rel 只有文件名，
 * dir 仅用于展示。
 */
export type OpenTarget =
  | { kind: "mounted"; projectId: string; rel: string }
  | { kind: "external"; projectId: string; rel: string; dir: string };

// ——— agent 记忆（对应 src-tauri/src/memory.rs）———

export interface MemoryItem {
  /** 不透明的 key（agent|workdir|file），只用来回传给 Rust */
  key: string;
  agent: string;
  /** 相对工程根的工作目录，根本身是空串 */
  workdir: string;
  file: string;
  title: string;
  description: string;
  /** feedback | project | reference | user | index | 其他 */
  kind: string;
  mtime: number;
}

export interface MemorySource {
  agent: string;
  workdir: string;
  /** 只用于展示 */
  dir: string;
  count: number;
}

/** 仓库里的 agent 说明文件，按普通文档打开。 */
export interface Instruction {
  rel: string;
  agents: string[];
  /** 它是另一份说明文件的软链时指向那一份 */
  aliasOf: string | null;
}

export interface MemoryScan {
  projectId: string;
  sources: MemorySource[];
  items: MemoryItem[];
  instructions: Instruction[];
  /** 没勾 Claude Code 时为 null */
  claudeHome: ClaudeHome | null;
  checkedAt: number;
}

/** ⌘K「记忆」范围的一条命中，片段三段拼接同 SearchHit。 */
export interface MemoryHit {
  projectId: string;
  projectName: string;
  key: string;
  title: string;
  kind: string;
  workdir: string;
  mtime: number;
  score: number;
  before: string;
  matched: string;
  after: string;
}

export interface MemoryDoc {
  key: string;
  text: string;
  mtime: number;
}
