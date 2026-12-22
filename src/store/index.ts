/**
 * 全局状态。用单 store + 细粒度 selector，而不是拆多个 store：
 * zustand 的重渲染边界由 selector 决定，不由 store 数量决定 ——
 * 正文组件只订阅当前标签，栏 1 拖拽排序不会触发它重渲染。
 *
 * 唯一纪律：组件里永远 `useStore(s => s.某个字段)`，
 * 不要 `useStore()` 整体取，否则任何字段变化都会重渲染该组件。
 *
 * 「当前空间」是阅读时的上下文：栏 1 只列它的工程，⌘K 默认只搜它。
 * 空间不参与文档扫描与路径解析 —— 那一层仍然只认 projectId + rel。
 *
 * 正文由标签页决定，栏 1 / 栏 2 只是浏览上下文：点工程只换列表，不动已开的标签；
 * 反过来切到别的工程的标签时，栏 1 / 栏 2 跟过去。
 */
import { tr } from "../i18n";
import { create } from "zustand";

import { listen } from "@tauri-apps/api/event";
import { open as pickDirectory } from "@tauri-apps/plugin-dialog";

import { api, errText } from "../api";
import { marksMemo } from "../lib/marks";
import { FONT_DEFAULT, clampFont } from "../lib/fontZoom";
import { fileStem } from "../lib/path";
import { readMemo } from "../lib/readState";
import { scrollMemo } from "../lib/scrollMemo";
import type {
  AddManyResult,
  Cluster,
  Config,
  Elsewhere,
  ListMode,
  MemoryScan,
  OpenTarget,
  PendingAbsorb,
  Project,
  ProjectOrder,
  ScanResult,
  SearchFields,
  SearchScope,
  SettingsPatch,
  Space,
  SpaceColor,
  SpacePatch,
  ThemeMode,
} from "../types";

/** 一个标签页：一篇打开的文档。 */
export interface Tab {
  /** `projectId:rel`。同一篇文档只占一个标签，再打开就是切过去 */
  key: string;
  projectId: string;
  rel: string;
  /** 展示名。先用调用方手里的（栏 2 / 搜索结果里都有），读到正文后以 Rust 算的为准 */
  title: string;
  /**
   * 预览标签（标题斜体）：单击打开的文档先占这个位置，下一次单击会替换它；
   * 双击、⌘+单击或在正文里滚动才固定下来。顺着列表一篇篇扫过去时标签不会越开越多。
   */
  preview: boolean;
  /** 临时查看（不属于任何已挂载工程）时它所在的目录。这类标签不落盘，重启即忘 */
  externalDir?: string;
  /** 记忆标签：rel 是记忆 key，正文换成记忆视图 */
  memory?: boolean;
}

/** 全屏查看器里的一张图：源码 + 它所在章节的标题（给查看器的标题栏当上下文）。 */
export interface DiagramItem {
  code: string;
  section: string;
}

/** 打开文档时的附加意图。 */
export interface OpenOpts {
  /**
   * 搜索结果带来的定位：正文滚到这一行，关键词交给查找条。
   * markId 是标注搜索进来的，正文按那条高亮定位，比行号准
   */
  jump?: { line: number; query: string; markId?: string };
  /** 固定打开（⌘+单击、中键、双击）：不占预览位；已经是预览的就地转正 */
  pin?: boolean;
  /** 调用方手里已有的标题，省得标签先闪一下文件名 */
  title?: string;
}

export const tabKey = (projectId: string, rel: string) => `${projectId}:${rel}`;

/** 记忆标签的 key。与文档标签分开命名，记忆 key 永远撞不上文档路径。 */
const memTabKey = (projectId: string, key: string) => `${projectId}:mem:${key}`;

export type SearchKind = "docs" | "marks" | "memory";

/** 当前标签。返回 store 里的原对象，引用稳定，可以直接当 selector 用。 */
export function activeTabOf(s: { tabs: Tab[]; activeKey: string | null }): Tab | null {
  if (!s.activeKey) return null;
  return s.tabs.find((t) => t.key === s.activeKey) ?? null;
}

/** 跳转 token 的发号器。单调递增且不随 pendingJump 置空而重置，正文才能可靠地去重。 */
let jumpSeq = 0;

/** 文档所在目录链上的每一级，树视图要把它们都展开用户才看得到自己在哪。 */
function dirChain(rel: string): string[] {
  const segs = rel.split("/");
  const out: string[] = [];
  for (let i = 1; i < segs.length; i++) out.push(segs.slice(0, i).join("/"));
  return out;
}

/** 稳定的空数组：selector 里 `?? []` 每次都返回新引用，会让订阅方无谓重渲染。 */
const NO_PROJECTS: Project[] = [];
const NO_SPACES: Space[] = [];

/** selector 里取空间列表，配置未就绪时返回同一个空数组。 */
export function spacesOf(config: Config | null): Space[] {
  return config?.spaces ?? NO_SPACES;
}

/** 某空间下的工程，保持配置里的顺序。 */
export function projectsOf(config: Config | null, spaceId: string | null): Project[] {
  if (!config || !spaceId) return NO_PROJECTS;
  return config.projects.filter((p) => p.spaceId === spaceId);
}

/**
 * 挂载之后还要用户拿主意的部分，由挂载确认框（spaces/MountReview）展示。
 * 两类要拿主意的：挂上会并入已挂载工程的（pending）、已挂在别的空间可以移过来的（elsewhere）。
 * failed 只是顺带列在同一个框里，免得同一次操作的结果分散在两处。
 */
export interface MountReview {
  /** 这次挂载的目标空间 */
  spaceId: string;
  /** 这一轮已经挂上的个数 */
  added: number;
  pending: PendingAbsorb[];
  elsewhere: Elsewhere[];
  failed: string[];
}

function needsReview(r: AddManyResult): boolean {
  return r.pending.length > 0 || r.elsewhere.length > 0;
}

/**
 * 一次挂载里没挂上的那部分，拼成可直接展示的一句话；没有则返回 null。
 * 只有一个目录且被拒时不报数 ——「0 个已挂载，1 个失败」不如直接说它为什么挂不上。
 * 有要用户拿主意的目录时也返回 null：确认框已经打开，这些原因列在框里，调用方不必再展示一遍。
 */
export function mountFailureText(r: AddManyResult): string | null {
  if (r.failed.length === 0 || needsReview(r)) return null;
  if (r.added.length === 0 && r.failed.length === 1) return r.failed[0];
  return tr("{0} mounted, {1} not mounted: {2}", r.added.length, r.failed.length, r.failed.join("; "));
}

export interface AppState {
  // —— 数据 ——
  config: Config | null;
  loading: boolean;
  /** 启动失败的原因。非空时整个应用只显示这条错误，而不是白屏。 */
  bootError: string | null;
  /** 当前实际是否暗色（system 模式下由系统决定）。mermaid 依赖它重绘。 */
  dark: boolean;
  /** 源目录已失效的项目 id 集合，栏 1 据此标红。 */
  brokenIds: Set<string>;

  // —— 导航 ——
  /** 栏 1 / 栏 2 的浏览上下文。与当前标签所属工程可以不同（点了别的工程还没开文档） */
  currentSpaceId: string | null;
  currentProjectId: string | null;
  /** 空间管理弹框是否打开。应用只有三栏一个界面，弹框就是全部「另一个页面」。 */
  spacesOpen: boolean;
  /** 弹框里正在查看的空间；null = 停在空间列表。 */
  spacesDetailId: string | null;
  /**
   * 文档簇选择器（「拆分挂载」的备选路径）。非 null 时叠一层弹框让用户勾选要挂载哪些目录。
   * truncated = 目录太大、遍历预算耗尽，候选不完整。
   */
  picker: { clusters: Cluster[]; spaceId: string; scanned: string; truncated: boolean } | null;
  /** 挂载确认框。非 null 时叠一层弹框，等用户决定并入 / 移到当前空间。 */
  mountReview: MountReview | null;
  /** 栏 2 显示当前工程的文档还是 agent 记忆。不落盘：记忆是偶尔去看的，启动回到文档 */
  listView: "docs" | "memory";
  /** 当前工程（栏 2 那个）的全部记忆。只在栏 2 切到记忆时才扫 */
  memory: MemoryScan | null;
  memoryLoading: boolean;
  memoryError: string | null;
  /** 设置弹框。 */
  settingsOpen: boolean;

  // —— 标签页 ——
  /** 打开的文档，按标签栏顺序。滚动位置由 scrollMemo 按文档记，切回来自然落回原处 */
  tabs: Tab[];
  /** 当前标签的 key；null = 一个都没开 */
  activeKey: string | null;
  /**
   * 打开文档后要做的定位（搜索结果带行号进来）。
   * token 单调递增，ContentPane 靠它区分「新的一次跳转」和「同一次的重渲染」。
   */
  pendingJump: { line: number; query: string; markId?: string; token: number } | null;
  /** 栏 3 右侧面板显示哪一段：章节目录还是这篇的标注。不落盘，每次启动回到目录。 */
  sidePanel: "toc" | "marks";
  setSidePanel: (v: "toc" | "marks") => void;
  /** 正文页内查找条。seed 是打开时预填的词（搜索结果带进来的）。 */
  findOpen: boolean;
  /** query 为 null = 保留输入框里现有的词，只是重新聚焦（⌘F 反复按） */
  findSeed: { query: string | null; token: number };
  /** 正在导出 PDF：按钮转圈、再按不重复发起（Rust 侧也只允许同时一份） */
  exporting: boolean;
  /** 一条短暂的全局提示（链接指向未挂载目录之类）。 */
  toast: string | null;
  /** 提示条上的动作（如「撤销」）。记着它属于哪条提示：别处直接改 toast 时旧动作不会跟到新提示上 */
  toastAction: { for: string; label: string; run: () => void } | null;
  /** 字号提示浮层：每次缩放 n 自增让它重新计时；edge = 已到上下限、这次没变 */
  fontHud: { size: number; edge: boolean; n: number } | null;
  /**
   * 全屏查看的图表。打开时把整篇的图一次取齐，查看器里能前后翻；
   * index 是正文里第几张图，关掉时据此把正文滚到最后看的那张。
   */
  diagramView: { items: DiagramItem[]; index: number } | null;

  // —— 当前项目的文档清单 ——
  scan: ScanResult | null;
  scanning: boolean;
  scanError: string | null;
  /** 树视图展开的目录 rel 集合 */
  expanded: Set<string>;

  /** ⌘K 搜索浮层是否打开 */
  paletteOpen: boolean;
  /** ⌘K 搜的是文档正文、标注还是 agent 记忆。关掉浮层再打开仍保留。 */
  searchKind: SearchKind;
  setSearchKind: (k: SearchKind) => void;
  /** ⌘K 的搜索范围。存在 store 里，关掉浮层再打开仍是上次的选择。 */
  searchScope: SearchScope;
  /** ⌘K 的匹配字段（标题/正文/文件名，多选）。关掉浮层再打开仍保留。 */
  searchFields: SearchFields;
  /**
   * 当前文档需要强制重读的信号（正文悬浮工具栏的「重新读取」按钮）。
   * 外部改动的发现由 ContentPane 自己轮询 mtime，不经过这里。
   */
  contentTick: number;

  // —— 布局 ——
  railW: number;
  listW: number;
  /** 右侧目录/标注栏宽 */
  tocW: number;
  /** 左侧栏（文档列表，钉住时连同工程栏）收起，只留正文 */
  sidebarCollapsed: boolean;
  /**
   * 工程列表钉成常驻的栏 1。默认不钉：切工程是「选一次、读很久」的低频动作，
   * 常驻一列等于永久让出正文的宽度；不钉时由栏 2 顶部的切换器（⌘O）承担。
   */
  railPinned: boolean;
  /** 工程切换器浮层（⌘O） */
  switcherOpen: boolean;
  /** 右侧目录 / 标注栏被手动收起（⌥⌘B），落盘 */
  tocHidden: boolean;
  /**
   * 当前这篇被自动收起了目录（短文 / 窄窗口，见 panes/useTocPanel.ts）。由正文上报，
   * 放在 store 是为了让 ⌥⌘B 与工具栏的目录按钮走同一个 `toggleToc`。
   */
  tocAuto: boolean;
  /** 自动收起的那篇被用户临时展开了：记标签 key，换一篇自然失效，不落盘 */
  tocPeekKey: string | null;
  /** 专注阅读：只留标签栏和正文（⌘.），不落盘 */
  focusMode: boolean;
  /**
   * 栏 2 停在「全部工程」：当前空间所有工程的文档按修改时间合在一起。
   * 「最近改了什么」本来就跨工程，有了它很多时候不必先切工程。
   * currentProjectId 照旧存在（记忆仍以它为准），只是栏 2 不按它筛。
   */
  spaceAll: boolean;
  /** 「全部工程」用的各工程扫描结果，键是 projectId。只含当前空间的工程 */
  spaceScans: Record<string, ScanResult>;
  spaceScanning: boolean;
  /** 最近切到过的工程，最近的在前（切换器置顶前几个） */
  recentProjects: string[];

  // —— 动作 ——
  boot: () => Promise<void>;
  /** 打开空间管理弹框；传 spaceId 则直接落到那个空间的详情。 */
  openSpaces: (spaceId?: string | null) => void;
  closeSpaces: () => void;
  /**
   * 主路径：选一个或多个目录 → 整个挂上。返回是否选了目录（用户可能取消）。
   * 有目录没挂上时抛出说明文案（见 `mountFailureText`），挂上的那些不受影响，调用方必须展示它。
   * 要用户拿主意的（并入、移到当前空间）不抛：`addProjects` 已经打开了挂载确认框。
   */
  pickAndAdd: (spaceId: string) => Promise<boolean>;
  /** 备选路径：选一个目录 → 扫出候选簇 → 打开勾选器。返回是否真的开了。 */
  pickAndDiscover: (spaceId: string) => Promise<boolean>;
  closePicker: () => void;
  /**
   * 挂载目录的唯一入口。不会并入已挂载的工程：会并入的、已挂在别的空间的，
   * 都交给挂载确认框（`mountReview`）让用户决定，这里只把能直接挂的挂上。
   */
  addProjects: (spaceId: string, paths: string[]) => Promise<AddManyResult>;
  /** 确认框里的「确认挂载」：把这个目录挂上，并入它里面已挂载的工程。 */
  confirmAbsorb: (path: string) => Promise<void>;
  /** 确认框里的「取消」：这个目录不挂了，什么都不动。 */
  dismissAbsorb: (path: string) => void;
  /** 确认框里的「移到当前空间」：目录已挂在别的空间，把那个工程移过来。 */
  moveHere: (projectId: string) => Promise<void>;
  closeMountReview: () => void;
  /** 窗口获焦时调：强制重扫当前工程与它的记忆。文件监听的替代品。 */
  refreshCurrent: () => void;
  setListView: (v: "docs" | "memory") => void;
  /** 扫当前工程的记忆。结果只在工程没变时写回 */
  loadMemory: (projectId: string) => Promise<void>;
  /** 打开一条记忆。与 openDoc 同一套预览 / 固定规则 */
  openMemory: (projectId: string, key: string, opts?: { pin?: boolean; title?: string }) => void;
  setPaletteOpen: (v: boolean) => void;
  openSettings: () => void;
  closeSettings: () => void;
  patchSettings: (patch: SettingsPatch) => Promise<void>;
  /** 指定（true，弹选择框）或清除（false）Claude Code 配置目录。取消选择时什么都不变。 */
  setClaudeDir: (pick: boolean) => Promise<void>;
  /** 快捷键缩放正文字号：1 放大、-1 缩小、0 还原默认。界面即时变，落盘去抖。 */
  zoomFont: (dir: 1 | -1 | 0) => void;
  /** 打开 / 关闭页内查找；传 seed 则预填并立刻查。 */
  setFindOpen: (v: boolean, seed?: string) => void;
  notify: (msg: string | null, action?: { label: string; run: () => void }) => void;
  /** 打开 / 翻页 / 关闭全屏图表。null = 关闭 */
  setDiagramView: (v: { items: DiagramItem[]; index: number } | null) => void;
  /** 用设置里的编辑器打开当前文档；搜索结果带了行号就一并传过去。 */
  openInEditor: () => void;
  /** 把当前标签（文档或记忆）导出成 PDF。保存位置由 Rust 弹框问。 */
  exportPdf: () => Promise<void>;
  setSearchScope: (s: SearchScope) => void;
  setSearchFields: (f: SearchFields) => void;
  setTheme: (mode: ThemeMode) => void;
  /** 让正文重新读一次文件（保留滚动位置）。正文悬浮工具栏的「重新读取」按钮用。 */
  reloadContent: () => void;
  selectSpace: (id: string | null) => void;
  selectProject: (id: string | null) => void;
  /** 在当前工程里打开一篇，openDoc 的简写。 */
  selectDoc: (rel: string, opts?: OpenOpts) => void;
  /**
   * 打开文档的唯一入口：栏 2、搜索结果、正文链接都走这里。
   * 已开着就切过去；否则按 opts.pin 决定占预览位还是新开固定标签。
   */
  openDoc: (projectId: string, rel: string, opts?: OpenOpts) => void;
  activateTab: (key: string) => void;
  /** 按位置切：⌘1…⌘8 是第几个，⌘9 永远是最后一个（与浏览器一致） */
  activateTabAt: (index: number) => void;
  /** 相对当前标签左右切，首尾循环 */
  cycleTab: (delta: 1 | -1) => void;
  closeTab: (key: string) => void;
  /** 只留这一个（标签右键菜单） */
  closeOtherTabs: (key: string) => void;
  /** 关掉它右边的全部（标签右键菜单） */
  closeTabsToRight: (key: string) => void;
  /** 拖动标签换位：把 fromKey 挪到 toKey 当前所在的位置 */
  moveTab: (fromKey: string, toKey: string) => void;
  /** 预览标签转正 */
  pinTab: (key: string) => void;
  /** 正文读到后用 Rust 算的标题校正标签名 */
  setTabTitle: (key: string, title: string) => void;
  /** 处理系统「打开方式」送来的文件：已挂载的走 openDoc，其余开成临时查看的标签。 */
  handleOpened: (targets: OpenTarget[]) => void;
  /** 把当前临时查看的文档所在目录挂到当前空间，标签原位换成正常文档。 */
  mountExternal: () => Promise<void>;
  setListMode: (projectId: string, mode: ListMode) => void;
  setColumnWidths: (rail: number, list: number) => void;
  setTocW: (w: number) => void;
  toggleSidebar: () => void;
  setRailPinned: (v: boolean) => void;
  setSwitcherOpen: (v: boolean) => void;
  toggleToc: () => void;
  toggleFocusMode: () => void;
  /** 进 / 出「全部工程」。进的时候拉一遍当前空间各工程的扫描 */
  setSpaceAll: (v: boolean) => void;
  loadSpaceScans: (opts?: { force?: boolean }) => Promise<void>;
  /**
   * autoEntry：一个标签都没开时落到入口文档。只在用户主动切工程 / 启动时要，
   * 窗口获焦引发的重扫不该替用户开文档。
   */
  loadScan: (projectId: string, opts?: { force?: boolean; autoEntry?: boolean }) => Promise<void>;
  toggleDir: (rel: string) => void;
  addSpace: (name: string) => Promise<Space>;
  removeSpace: (id: string) => Promise<void>;
  updateSpace: (id: string, patch: SpacePatch) => Promise<void>;
  reorderSpaces: (ids: string[]) => Promise<void>;
  removeProject: (id: string) => Promise<void>;
  renameProject: (id: string, name: string) => Promise<void>;
  relocateProject: (id: string, path: string) => Promise<void>;
  setProjectColor: (id: string, color: SpaceColor | "") => Promise<void>;
  setProjectDivider: (id: string, divider: boolean, label?: string | null) => Promise<void>;
  moveProject: (id: string, spaceId: string) => Promise<void>;
  arrangeProjects: (spaceId: string, items: ProjectOrder[]) => Promise<void>;
  refreshHealth: () => Promise<void>;
}

/** UI 状态回写是高频操作（拖列宽），去抖后再落盘。 */
function debounce<T extends (...a: never[]) => void>(fn: T, ms: number) {
  let t: ReturnType<typeof setTimeout> | undefined;
  return (...args: Parameters<T>) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

/**
 * 首次启动的栏宽。按默认窗口 1280px 算：各栏 + 目录之后正文还要留出 600px 以上的阅读宽度。
 * 目录只放短标题，给多了是在挤正文；拖动分隔条双击也回到这里。
 * 栏 2 比工程栏常驻的年代宽 40px：工程栏默认不常驻，让出的宽度分一点给单行条目
 * （「全部工程」的行尾还要放工程名），一行才放得下十来个字。
 */
export const RAIL_DEFAULT = 160;
export const LIST_DEFAULT = 280;
export const TOC_DEFAULT = 168;

const persistWidths = debounce((rail: number, list: number) => {
  void api.uiStatePatch({ columnWidths: [rail, list] });
}, 400);

const persistTocW = debounce((w: number) => {
  void api.uiStatePatch({ tocW: w });
}, 400);

/** 标签栏落盘。连按 ↑↓ 在栏 2 里扫文档会连续替换预览标签，去抖后只写最后一次。 */
const persistTabs = debounce((tabs: Tab[], activeKey: string | null) => {
  // 临时查看的根只在本次进程里登记过，重启后 id 就失效了
  const keep = tabs.filter((t) => !t.externalDir);
  const active = Math.max(0, keep.findIndex((t) => t.key === activeKey));
  void api.uiStatePatch({
    tabs: [
      keep.map(({ projectId, rel, title, preview, memory }) => ({ projectId, rel, title, preview, memory })),
      active,
    ],
  });
}, 300);

/** 快捷键缩放后还没落盘的字号；timer 为 0 表示没有待写的 */
const fontSave = { timer: 0, size: 0 };

let tocAnimTimer = 0;
/**
 * 给右侧面板的下一次展开 / 收起开过渡（SidePanel.tsx 的 `.sp-slot`，ContentPane.css）。
 * 与侧栏的 `sidebar-anim` 不同，这个用完就摘：面板还会因为换篇（短文自动收起）而开合，
 * 那是跟着切标签发生的，每切一次右边滑一下只会让人分心。只有用户亲手切的那一下才播。
 */
function animateToc() {
  document.body.classList.add("toc-anim");
  window.clearTimeout(tocAnimTimer);
  tocAnimTimer = window.setTimeout(() => document.body.classList.remove("toc-anim"), 400);
}

export const useStore = create<AppState>((set, get) => ({
  config: null,
  loading: true,
  bootError: null,
  dark: document.documentElement.dataset.theme === "dark",
  brokenIds: new Set(),

  currentSpaceId: null,
  currentProjectId: null,
  spacesOpen: false,
  spacesDetailId: null,
  picker: null,
  listView: "docs",
  memory: null,
  memoryLoading: false,
  memoryError: null,
  settingsOpen: false,
  tabs: [],
  activeKey: null,
  pendingJump: null,
  sidePanel: "toc",
  findOpen: false,
  findSeed: { query: null, token: 0 },
  exporting: false,
  toast: null,
  toastAction: null,
  fontHud: null,
  diagramView: null,
  mountReview: null,

  scan: null,
  scanning: false,
  scanError: null,
  expanded: new Set<string>(),

  paletteOpen: false,
  searchKind: "docs",
  searchScope: "space",
  searchFields: { title: true, body: true, filename: true },
  contentTick: 0,

  railW: RAIL_DEFAULT,
  listW: LIST_DEFAULT,
  tocW: TOC_DEFAULT,
  sidebarCollapsed: false,
  railPinned: false,
  switcherOpen: false,
  tocHidden: false,
  tocAuto: false,
  tocPeekKey: null,
  focusMode: false,
  spaceAll: false,
  spaceScans: {},
  spaceScanning: false,
  recentProjects: [],

  async boot() {
    let config: Config;
    try {
      config = await api.configGet();
    } catch (e) {
      set({ loading: false, bootError: errText(e) });
      return;
    }
    const [rail, list] = config.uiState.columnWidths ?? [];
    const tocW = config.uiState.tocW ?? TOC_DEFAULT;

    // 恢复上次现场：空间没了就回落到第一个空间，工程不属于该空间就回落到它的首个工程
    const spaceId =
      config.spaces.find((s) => s.id === config.uiState.lastSpaceId)?.id ??
      config.spaces[0]?.id ??
      null;
    const mine = projectsOf(config, spaceId);
    const projectId =
      mine.find((p) => p.id === config.uiState.lastProjectId)?.id ?? mine[0]?.id ?? null;

    // 恢复标签栏。工程已卸载的丢掉；文件被删了的留着，点开时正文会说明并给出关闭按钮 ——
    // 启动时逐个 stat 等于又去碰一遍各工程目录
    const known = new Set(config.projects.map((p) => p.id));
    const seen = new Set<string>();
    const tabs: Tab[] = [];
    for (const t of config.uiState.tabs ?? []) {
      const key = t.memory ? memTabKey(t.projectId, t.rel) : tabKey(t.projectId, t.rel);
      // rel 为空的记忆标签是旧版的「记忆概览」，已经没有这一页
      if (!known.has(t.projectId) || seen.has(key) || (t.memory && !t.rel)) continue;
      seen.add(key);
      tabs.push({
        key,
        projectId: t.projectId,
        rel: t.rel,
        title: t.title || fileStem(t.rel),
        preview: t.preview,
        memory: t.memory || undefined,
      });
    }
    const active = tabs[Math.min(config.uiState.activeTab ?? 0, tabs.length - 1)] ?? null;

    set({
      config,
      loading: false,
      railW: rail || RAIL_DEFAULT,
      listW: list || LIST_DEFAULT,
      tocW,
      sidebarCollapsed: config.uiState.sidebarCollapsed ?? false,
      railPinned: config.uiState.railPinned ?? false,
      tocHidden: config.uiState.tocHidden ?? false,
      spaceAll: config.uiState.spaceAll ?? false,
      recentProjects: (config.uiState.recentProjects ?? []).filter((id) => known.has(id)),
      currentSpaceId: spaceId,
      currentProjectId: projectId,
      tabs,
      activeKey: active?.key ?? null,
      // 一个空间都没有时直接把管理弹框推到面前，省掉「空状态里再点一下」
      spacesOpen: config.spaces.length === 0,
      spacesDetailId: null,
    });
    applyTheme(config.settings.theme);
    scrollMemo.seed(config.uiState.scrollByDoc);
    marksMemo.seed(config.uiState.marksByDoc);
    readMemo.seed(config.uiState.readByDoc);
    // 平台决定系统栏给窗口按钮留白的方向
    void api
      .platform()
      .then((os) => {
        document.documentElement.dataset.platform = os;
      })
      .catch(() => {
        document.documentElement.dataset.platform = "macos";
      });
    // 启动不做任何工程目录的 IO：健康检查等打开空间管理页再做，
    // 当前工程的扫描（以及下面「全部工程」那个例外）是仅有的读盘
    if (projectId) {
      set({ expanded: new Set(config.uiState.expandedDirs[projectId] ?? []) });
      void get().loadScan(projectId, { autoEntry: true });
    }
    // 上次停在「全部工程」：栏 2 要的是整个空间的清单。这会读当前空间各工程的目录，
    // 是「启动不碰工程目录」的唯一例外 —— 用户选了这个视图，就是要它一开窗就在
    if (get().spaceAll) void get().loadSpaceScans();
    // 冷启动是被「打开方式」拉起来的：Apple Event 早于 webview 就绪，文件在队列里等着
    void api
      .openPending()
      .then((targets) => get().handleOpened(targets))
      .catch(() => {});
  },

  openSpaces: (spaceId = null) => {
    set({ spacesOpen: true, spacesDetailId: spaceId });
    // 失效标记只在管理页有意义，探测也只在这时做
    void get().refreshHealth();
  },

  closeSpaces: () => set({ spacesOpen: false }),

  async pickAndAdd(spaceId) {
    // 用系统原生目录选择器：自建目录浏览器要在 Rust 侧重做一套列目录接口，
    // 而原生对话框本来就带收藏夹、最近位置和搜索。开多选：一次挂多个同级目录。
    const picked = await pickDirectory({
      directory: true,
      multiple: true,
      title: tr("Choose folders to mount (multiple allowed)"),
    });
    // 多选返回 string[]，单选返回 string | null；统一成数组
    const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
    if (paths.length === 0) return false;
    const result = await get().addProjects(spaceId, paths);
    // 被拒的目录（已挂在别的空间、落在已挂载工程的范围内…）不是命令失败，只在返回值里。
    // 这里不抛出去，用户看到的就是「选了却没出现」且没有任何解释；
    // 挂上的那些此刻已经生效，抛错只是把没挂上的原因交给调用方展示
    const failure = mountFailureText(result);
    if (failure) throw new Error(failure);
    return true;
  },

  async pickAndDiscover(spaceId) {
    const picked = await pickDirectory({
      directory: true,
      multiple: false,
      title: tr("Choose a folder to scan"),
    });
    if (typeof picked !== "string") return false;
    const d = await api.clusterDiscover(picked);
    set({ picker: { clusters: d.clusters, spaceId, scanned: picked, truncated: d.truncated } });
    return true;
  },

  closePicker: () => set({ picker: null }),

  async addProjects(spaceId, paths) {
    const result = await api.projectAddMany(spaceId, paths);
    if (result.added.length > 0) await afterMount(set, get, spaceId, result.added);
    if (needsReview(result)) {
      set({
        mountReview: {
          spaceId,
          added: result.added.length,
          pending: result.pending,
          elsewhere: result.elsewhere,
          failed: result.failed,
        },
      });
    }
    return result;
  },

  async confirmAbsorb(path) {
    const review = get().mountReview;
    if (!review) return;
    const r = await api.projectAddMany(review.spaceId, [path], true);
    if (r.added.length > 0) await afterMount(set, get, review.spaceId, r.added);
    const cur = get().mountReview;
    if (!cur) return;
    settleReview(set, {
      ...cur,
      added: cur.added + r.added.length,
      pending: cur.pending.filter((p) => p.path !== path),
      // 从报告到确认之间配置可能变了（比如这个目录刚被挂到别处），新的去向照样列出来
      elsewhere: [...cur.elsewhere, ...r.elsewhere],
      failed: [...cur.failed, ...r.failed],
    });
  },

  dismissAbsorb(path) {
    const cur = get().mountReview;
    if (cur) settleReview(set, { ...cur, pending: cur.pending.filter((p) => p.path !== path) });
  },

  async moveHere(projectId) {
    const review = get().mountReview;
    if (!review) return;
    await get().moveProject(projectId, review.spaceId);
    // 空间原本是空的就选上它，与新挂一个工程时一致，回到阅读时不会看到空栏
    if (get().currentSpaceId === review.spaceId && get().currentProjectId === null) {
      get().selectProject(projectId);
    }
    const cur = get().mountReview;
    if (cur) {
      settleReview(set, {
        ...cur,
        elsewhere: cur.elsewhere.filter((e) => e.projectId !== projectId),
      });
    }
  },

  closeMountReview: () => set({ mountReview: null }),

  refreshCurrent() {
    const { currentProjectId } = get();
    if (get().spaceAll) void get().loadSpaceScans({ force: true });
    if (currentProjectId) {
      void get().loadScan(currentProjectId, { force: true });
      if (get().listView === "memory") void get().loadMemory(currentProjectId);
    }
  },

  setListView(listView) {
    set({ listView });
    // 记忆按工程算，「全部工程」下没有意义。栏 2 头部已在那时把「记忆」置灰，这里只是兜底
    if (listView === "memory" && get().spaceAll) get().setSpaceAll(false);
    const pid = get().currentProjectId;
    // 切过去就重扫：记忆是 agent 在别处写的，上次扫的那份多半已经旧了
    if (listView === "memory" && pid) void get().loadMemory(pid);
  },

  async loadMemory(projectId) {
    set({ memoryLoading: true, memoryError: null });
    try {
      const memory = await api.memoryScan(projectId);
      if (get().currentProjectId !== projectId) return;
      set({ memory, memoryLoading: false });
    } catch (e) {
      if (get().currentProjectId !== projectId) return;
      set({ memoryLoading: false, memoryError: errText(e) });
    }
  },

  openMemory(projectId, key, opts = {}) {
    if (!get().config?.projects.some((p) => p.id === projectId)) return;
    set({ spacesOpen: false, listView: "memory", pendingJump: null });
    revealMemory(set, get, projectId);
    if (!get().memory && !get().memoryLoading) void get().loadMemory(projectId);
    const tkey = memTabKey(projectId, key);
    const item = get().memory?.items.find((i) => i.key === key);
    const title =
      opts.title ?? get().tabs.find((t) => t.key === tkey)?.title ?? item?.title ?? fileStem(key.split("|").pop() ?? key);
    placeTab(set, get, { key: tkey, projectId, rel: key, title, preview: !opts.pin, memory: true });
  },

  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),

  openSettings: () => set({ settingsOpen: true }),
  closeSettings: () => set({ settingsOpen: false }),

  async patchSettings(patch) {
    // 还有没落盘的缩放就并进这次：否则返回的配置带着旧字号，界面会跳回去
    if (fontSave.timer) {
      clearTimeout(fontSave.timer);
      fontSave.timer = 0;
      patch = { fontSize: fontSave.size, ...patch };
    }
    const config = await api.settingsPatch(patch);
    set({ config });
    applyTheme(config.settings.theme);
    // 排除规则变了，Rust 侧缓存已全部作废，当前工程要重扫
    if (patch.excludeDirs || patch.useGitignore !== undefined) {
      const pid = get().currentProjectId;
      if (pid) void get().loadScan(pid, { force: true });
    }
    if (patch.memory) {
      const pid = get().currentProjectId;
      if (pid && get().listView === "memory") void get().loadMemory(pid);
    }
  },

  async setClaudeDir(pick) {
    const config = pick ? await api.memoryClaudeDirPick() : await api.memoryClaudeDirReset();
    if (!config) return;
    set({ config });
    const pid = get().currentProjectId;
    if (pid && get().listView === "memory") void get().loadMemory(pid);
  },

  zoomFont(dir) {
    const config = get().config;
    if (!config) return;
    const cur = config.settings.fontSize;
    const size = dir === 0 ? FONT_DEFAULT : clampFont(cur + dir);
    set({ fontHud: { size, edge: dir !== 0 && size === cur, n: (get().fontHud?.n ?? 0) + 1 } });
    if (size === cur) return;
    // 先改内存里的配置让正文立刻重排，落盘去抖：按住 ⌘= 连发时只写最后一次，
    // 也避免几个并发的 patch 在 Rust 侧乱序落地
    set({ config: { ...config, settings: { ...config.settings, fontSize: size } } });
    fontSave.size = size;
    if (fontSave.timer) clearTimeout(fontSave.timer);
    fontSave.timer = window.setTimeout(() => {
      fontSave.timer = 0;
      api.settingsPatch({ fontSize: size }).catch((e) => get().notify(errText(e)));
    }, 400);
  },

  setSidePanel: (v) => set({ sidePanel: v }),

  setFindOpen(v, seed) {
    if (v) {
      set({ findOpen: true, findSeed: { query: seed ?? null, token: get().findSeed.token + 1 } });
    } else {
      set({ findOpen: false });
    }
  },

  notify: (toast, action) => set({ toast, toastAction: toast && action ? { for: toast, ...action } : null }),

  setDiagramView: (diagramView) => set({ diagramView }),

  openInEditor() {
    const tab = activeTabOf(get());
    if (!tab) return;
    if (tab.memory) {
      if (tab.rel) api.memoryOpenInEditor(tab.projectId, tab.rel).catch((e) => set({ toast: errText(e) }));
      return;
    }
    api
      .openInEditor(tab.projectId, tab.rel, get().pendingJump?.line || undefined)
      .catch((e) => set({ toast: errText(e) }));
  },

  async exportPdf() {
    const s = get();
    const tab = activeTabOf(s);
    if (!tab || !tab.rel || s.exporting) return;
    // 记忆的标签名可能还是文件名（从链接打开、列表没扫到），以扫描出的标题与描述为准
    const item =
      tab.memory && s.memory?.projectId === tab.projectId
        ? s.memory.items.find((i) => i.key === tab.rel)
        : undefined;
    const title = item?.title || tab.title || tab.rel.split(/[/|]/).pop() || "";
    set({ exporting: true });
    try {
      const name = await api.exportPdf(tab.projectId, tab.rel, !!tab.memory, title, item?.description || null);
      if (name) {
        get().notify(tr("Exported {0}", name), {
          label: tr("Show file"),
          run: () => void api.exportReveal().catch((e) => get().notify(errText(e))),
        });
      }
    } catch (e) {
      get().notify(errText(e));
    } finally {
      set({ exporting: false });
    }
  },

  setSearchKind: (searchKind) => set({ searchKind }),
  setSearchScope: (searchScope) => set({ searchScope }),
  setSearchFields: (searchFields) => set({ searchFields }),

  setTheme(mode) {
    const config = get().config;
    if (config) {
      set({ config: { ...config, settings: { ...config.settings, theme: mode } } });
    }
    applyTheme(mode);
    void api.settingsPatch({ theme: mode });
  },

  reloadContent: () => set({ contentTick: get().contentTick + 1 }),

  selectSpace(id) {
    if (get().currentSpaceId === id) return;
    const cfg = get().config;
    // 切空间等于换上下文：落到这个空间里最近用过的那个工程（没有就第一个），少一次点击，
    // 也不会把人扔到一个从没打算看的工程上
    const mine = projectsOf(cfg, id);
    const first =
      get().recentProjects.find((pid) => mine.some((p) => p.id === pid)) ?? mine[0]?.id ?? null;
    set({
      currentSpaceId: id,
      currentProjectId: first,
      memory: null,
      scan: null,
      expanded: new Set(first ? (cfg?.uiState.expandedDirs[first] ?? []) : []),
    });
    if (id) void api.uiStatePatch({ lastSpaceId: id });
    // 「全部工程」跟着空间走：停在它上面切空间，看到的是新空间的全部
    set({ spaceScans: {} });
    if (get().spaceAll) void get().loadSpaceScans();
    if (first) {
      void api.uiStatePatch({ lastProjectId: first });
      touchRecent(set, get, first);
      void get().loadScan(first, { autoEntry: true });
      if (get().listView === "memory") void get().loadMemory(first);
    }
  },

  selectProject(id) {
    // 明确点了某个工程就是要看它自己的清单，退出「全部工程」
    if (get().spaceAll) get().setSpaceAll(false);
    if (get().currentProjectId === id) {
      return;
    }
    const cfg = get().config;
    // 可以直接选别的空间的工程（⌘K 搜到的）：空间跟着换，但不走 selectSpace ——
    // 那条路会先落到该空间的第一个工程，没开标签时还会替它打开入口文档
    const target = id ? cfg?.projects.find((p) => p.id === id) : undefined;
    if (target && target.spaceId !== get().currentSpaceId) {
      set({ currentSpaceId: target.spaceId, spaceScans: {} });
      void api.uiStatePatch({ lastSpaceId: target.spaceId });
    }
    set({
      currentProjectId: id,
      memory: null,
      scan: null,
      // 恢复该项目上次的目录展开状态
      expanded: new Set(id ? (cfg?.uiState.expandedDirs[id] ?? []) : []),
    });
    if (id) {
      void api.uiStatePatch({ lastProjectId: id });
      touchRecent(set, get, id);
      // 强制重扫：没有文件监听，切工程就是「上次看它之后可能改了」的时刻。
      // 一次扫描只看 markdown 且跳过依赖目录，几十毫秒，不值得为它维护缓存一致性。
      void get().loadScan(id, { force: true, autoEntry: true });
      if (get().listView === "memory") void get().loadMemory(id);
    }
  },

  async loadScan(projectId, { force = false, autoEntry = false } = {}) {
    set({ scanning: true, scanError: null });
    try {
      const scan = await api.docScan(projectId, force);
      // 只有当前项目没变时才写回，避免快速切换时旧结果覆盖新结果
      if (get().currentProjectId !== projectId) return;
      set({ scan, scanning: false });
      // 一个标签都没开时落到入口文档，省掉一次点击；开着文档就别替用户做主
      if (autoEntry && get().tabs.length === 0 && scan.entry) get().openDoc(projectId, scan.entry);
    } catch (e) {
      if (get().currentProjectId !== projectId) return;
      set({ scanning: false, scanError: errText(e) });
    }
  },

  toggleDir(rel) {
    const next = new Set(get().expanded);
    if (next.has(rel)) next.delete(rel);
    else next.add(rel);
    set({ expanded: next });
    const pid = get().currentProjectId;
    if (pid) saveExpanded(set, get, pid, next);
  },

  selectDoc(rel, opts) {
    const pid = get().currentProjectId;
    if (pid) get().openDoc(pid, rel, opts);
  },

  openDoc(projectId, rel, opts = {}) {
    if (!get().config?.projects.some((p) => p.id === projectId)) return;
    // 搜索结果可能是在弹框开着时点的，打开文档就该让路
    set({ spacesOpen: false });
    revealDoc(set, get, projectId, rel);

    const key = tabKey(projectId, rel);
    const { tabs, scan, currentProjectId } = get();
    const title =
      opts.title ??
      tabs.find((t) => t.key === key)?.title ??
      (currentProjectId === projectId ? scan?.flat.find((d) => d.rel === rel)?.title : undefined) ??
      fileStem(rel);
    placeTab(set, get, { key, projectId, rel, title, preview: !opts.pin });
    set({ pendingJump: opts.jump ? { ...opts.jump, token: ++jumpSeq } : null });
  },

  activateTab(key) {
    if (get().activeKey === key) return;
    const tab = get().tabs.find((t) => t.key === key);
    if (!tab) return;
    // 临时查看的文档不属于任何工程，栏 1 / 栏 2 不跟；记忆标签让栏 2 换到记忆
    if (tab.memory) {
      revealMemory(set, get, tab.projectId);
      set({ listView: "memory" });
      // 工程没变时 revealMemory 不会重拉；启动恢复出来的记忆标签此前从没加载过记忆，栏 2 会是空的
      if (!get().memory && !get().memoryLoading) void get().loadMemory(tab.projectId);
    } else if (!tab.externalDir) revealDoc(set, get, tab.projectId, tab.rel);
    // 定位只属于搜索时打开的那一次，切回来不该再跳
    set({ pendingJump: null });
    commitTabs(set, get().tabs, key);
  },

  activateTabAt(index) {
    const { tabs } = get();
    const t = index >= 8 ? tabs[tabs.length - 1] : tabs[index];
    if (t) get().activateTab(t.key);
  },

  cycleTab(delta) {
    const { tabs, activeKey } = get();
    if (tabs.length < 2) return;
    const i = tabs.findIndex((t) => t.key === activeKey);
    get().activateTab(tabs[(i + delta + tabs.length) % tabs.length].key);
  },

  closeTab(key) {
    const { tabs, activeKey } = get();
    const i = tabs.findIndex((t) => t.key === key);
    if (i < 0) return;
    const next = tabs.filter((t) => t.key !== key);
    if (activeKey !== key) {
      commitTabs(set, next, activeKey);
      return;
    }
    // 关的是当前标签：落到右边那个，没有就左边 —— 与浏览器一致
    const fallback = next[i] ?? next[i - 1];
    commitTabs(set, next, null);
    set({ pendingJump: null });
    if (fallback) get().activateTab(fallback.key);
  },

  closeOtherTabs(key) {
    const { tabs, activeKey } = get();
    const keep = tabs.find((t) => t.key === key);
    if (!keep || tabs.length === 1) return;
    // 右键的不一定是当前标签：留下的那个就成了当前标签
    commitTabs(set, [keep], activeKey === key ? key : null);
    if (activeKey !== key) get().activateTab(key);
  },

  closeTabsToRight(key) {
    const { tabs, activeKey } = get();
    const i = tabs.findIndex((t) => t.key === key);
    if (i < 0 || i === tabs.length - 1) return;
    const next = tabs.slice(0, i + 1);
    if (next.some((t) => t.key === activeKey)) {
      commitTabs(set, next, activeKey);
      return;
    }
    // 当前标签在被关掉的那一段里：落到右键的这个标签上
    commitTabs(set, next, null);
    get().activateTab(key);
  },

  moveTab(fromKey, toKey) {
    const { tabs, activeKey } = get();
    const from = tabs.findIndex((t) => t.key === fromKey);
    const to = tabs.findIndex((t) => t.key === toKey);
    if (from < 0 || to < 0 || from === to) return;
    const next = tabs.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    commitTabs(set, next, activeKey);
  },

  pinTab(key) {
    const { tabs, activeKey } = get();
    if (!tabs.some((t) => t.key === key && t.preview)) return;
    commitTabs(set, tabs.map((t) => (t.key === key ? { ...t, preview: false } : t)), activeKey);
  },

  setTabTitle(key, title) {
    const { tabs, activeKey } = get();
    if (!title || !tabs.some((t) => t.key === key && t.title !== title)) return;
    commitTabs(set, tabs.map((t) => (t.key === key ? { ...t, title } : t)), activeKey);
  },

  handleOpened(targets) {
    // 一次选中多篇「打开方式」就各开一个标签，停在最后一篇。
    // 用户在 Finder 里明确选了它们，都按固定标签开，不占预览位
    for (const t of targets) {
      if (t.kind === "mounted") {
        get().openDoc(t.projectId, t.rel, { pin: true });
        continue;
      }
      set({ spacesOpen: false, pendingJump: null });
      placeTab(set, get, {
        key: tabKey(t.projectId, t.rel),
        projectId: t.projectId,
        rel: t.rel,
        title: fileStem(t.rel),
        preview: false,
        externalDir: t.dir,
      });
    }
  },

  async mountExternal() {
    const tab = activeTabOf(get());
    const dir = tab?.externalDir;
    const spaceId = get().currentSpaceId;
    if (!tab || !dir || !spaceId) return;
    try {
      // 与「添加工程」走同一个入口：这个目录里若有已挂载的工程，同样要先问过才并入。
      // 临时标签转成普通文档由 afterMount 统一做，确认之后才挂上的也能转
      const failure = mountFailureText(await get().addProjects(spaceId, [dir]));
      if (failure) set({ toast: failure });
    } catch (e) {
      set({ toast: errText(e) });
    }
  },

  setListMode(projectId, mode) {
    const config = get().config;
    if (!config) return;
    set({
      config: {
        ...config,
        uiState: {
          ...config.uiState,
          listModeByProject: { ...config.uiState.listModeByProject, [projectId]: mode },
        },
      },
    });
    void api.uiStatePatch({ listMode: [projectId, mode] });
  },

  setColumnWidths(rail, list) {
    set({ railW: rail, listW: list });
    persistWidths(rail, list);
  },

  setTocW(w) {
    set({ tocW: w });
    persistTocW(w);
  },

  toggleSidebar() {
    // 打开侧栏的过渡（见 ThreeColumn.css）。挂在这里而不是常开：启动时落位不该有动画
    document.body.classList.add("sidebar-anim");
    // 专注模式下侧栏是被它藏起来的：按 ⌘B 想看侧栏，就先退出专注
    if (get().focusMode) {
      set({ focusMode: false, sidebarCollapsed: false });
      void api.uiStatePatch({ sidebarCollapsed: false });
      return;
    }
    const v = !get().sidebarCollapsed;
    set({ sidebarCollapsed: v });
    void api.uiStatePatch({ sidebarCollapsed: v });
  },

  setRailPinned(v) {
    document.body.classList.add("sidebar-anim");
    set({ railPinned: v, switcherOpen: false });
    void api.uiStatePatch({ railPinned: v });
  },

  setSwitcherOpen: (v) => set({ switcherOpen: v }),

  toggleToc() {
    animateToc();
    // 点一下永远翻转面板此刻的可见性，三种「不可见」的来由各自解除
    const s = get();
    const peek = s.activeKey !== null && s.tocPeekKey === s.activeKey;
    if (tocVisible(s)) {
      // 自动收起的文档上是临时展开的：收回临时展开即可，不该顺手把别的长文的目录也关掉
      if (s.tocAuto) set({ tocPeekKey: null });
      else {
        set({ tocHidden: true });
        void api.uiStatePatch({ tocHidden: true });
      }
      return;
    }
    if (s.focusMode) set({ focusMode: false });
    if (s.tocHidden) {
      set({ tocHidden: false });
      void api.uiStatePatch({ tocHidden: false });
    }
    // 解除之后这篇仍会被自动收起：用户刚说了要看，就对这篇展开
    if (s.tocAuto && !peek) set({ tocPeekKey: s.activeKey });
  },

  toggleFocusMode() {
    document.body.classList.add("sidebar-anim");
    animateToc();
    set({ focusMode: !get().focusMode, switcherOpen: false });
  },

  setSpaceAll(v) {
    if (get().spaceAll === v) return;
    set({ spaceAll: v });
    void api.uiStatePatch({ spaceAll: v });
    if (v) {
      // 记忆按工程算，「全部工程」只有文档
      if (get().listView === "memory") set({ listView: "docs" });
      void get().loadSpaceScans();
    }
  },

  async loadSpaceScans({ force = false } = {}) {
    const spaceId = get().currentSpaceId;
    const ids = projectsOf(get().config, spaceId).map((p) => p.id);
    set({ spaceScanning: true });
    // 各工程的扫描在 Rust 侧有缓存（index.rs），不强制时多数直接命中；
    // 并发度压在 4，二十来个工程一起扫不至于把磁盘打满
    const out: Record<string, ScanResult> = {};
    let next = 0;
    const worker = async () => {
      while (next < ids.length) {
        const id = ids[next++];
        try {
          out[id] = await api.docScan(id, force);
        } catch {
          // 目录不见了的工程在「全部」里直接略过，它自己的清单会说明原因
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, ids.length) }, worker));
    // 扫的过程中切了空间，结果作废
    if (get().currentSpaceId !== spaceId) return;
    set({ spaceScans: out, spaceScanning: false });
  },

  async addSpace(name) {
    const space = await api.spaceAdd(name);
    const config = get().config;
    if (config) set({ config: { ...config, spaces: [...config.spaces, space] } });
    // 第一个空间建出来时顺手设为当前，否则栏 1 会是空的
    if (!get().currentSpaceId) set({ currentSpaceId: space.id });
    return space;
  },

  async removeSpace(id) {
    await api.spaceRemove(id);
    const config = get().config;
    if (!config) return;
    const spaces = config.spaces.filter((s) => s.id !== id);
    const projects = config.projects.filter((p) => p.spaceId !== id);
    const next: Config = { ...config, spaces, projects };
    // 正在看的空间被删了就退回空间列表，而不是停在一个空详情上
    set({ config: next, spacesDetailId: get().spacesDetailId === id ? null : get().spacesDetailId });

    // 当前上下文被删掉了：回落到第一个空间及它的首个工程
    if (get().currentSpaceId === id) {
      const fallback = spaces[0]?.id ?? null;
      const first = projectsOf(next, fallback)[0]?.id ?? null;
      set({
        currentSpaceId: fallback,
        currentProjectId: first,
        scan: null,
        memory: null,
        expanded: new Set(),
      });
      if (first) {
        void get().loadScan(first);
        if (get().listView === "memory") void get().loadMemory(first);
      }
    }
    const doomed = new Set(config.projects.filter((p) => p.spaceId === id).map((p) => p.id));
    dropTabs(set, get, (pid) => doomed.has(pid));
  },

  async updateSpace(id, patch) {
    const updated = await api.spaceUpdate(id, patch);
    const config = get().config;
    if (!config) return;
    set({
      config: { ...config, spaces: config.spaces.map((s) => (s.id === id ? updated : s)) },
    });
  },

  async reorderSpaces(ids) {
    const config = get().config;
    if (!config) return;
    // 乐观更新：拖拽松手要立刻定位，不能等 IPC 往返
    const byId = new Map(config.spaces.map((s) => [s.id, s]));
    const spaces = ids.map((i) => byId.get(i)!).filter(Boolean);
    set({ config: { ...config, spaces } });
    try {
      await api.spaceReorder(ids);
    } catch (e) {
      // 没落盘就退回原顺序，否则界面与磁盘各执一词，重启后顺序又变回去
      const cur = get().config;
      if (cur) set({ config: { ...cur, spaces: config.spaces } });
      throw e;
    }
  },

  async removeProject(id) {
    await api.projectRemove(id);
    const config = get().config;
    if (!config) return;
    const projects = config.projects.filter((p) => p.id !== id);
    const next: Config = { ...config, projects };
    set({ config: next });
    if (get().currentProjectId === id) {
      const fallback = projectsOf(next, get().currentSpaceId)[0]?.id ?? null;
      set({
        currentProjectId: fallback,
        scan: null,
        // 记忆按工程算，留着上一个工程的会被当成新工程的列出来
        memory: null,
        expanded: new Set(),
      });
      if (fallback) {
        void get().loadScan(fallback);
        if (get().listView === "memory") void get().loadMemory(fallback);
      }
    }
    dropTabs(set, get, (pid) => pid === id);
  },

  async renameProject(id, name) {
    const updated = await api.projectRename(id, name);
    const config = get().config;
    if (!config) return;
    set({
      config: {
        ...config,
        projects: config.projects.map((p) => (p.id === id ? updated : p)),
      },
    });
  },

  async relocateProject(id, path) {
    const updated = await api.projectSetPath(id, path);
    const config = get().config;
    if (!config) return;
    set({
      config: { ...config, projects: config.projects.map((p) => (p.id === id ? updated : p)) },
    });
    await get().refreshHealth();
    // 换了目录就得重扫，缓存已在 Rust 侧作废
    if (get().currentProjectId === id) await get().loadScan(id, { force: true });
  },

  async setProjectColor(id, color) {
    const updated = await api.projectSetColor(id, color);
    const config = get().config;
    if (!config) return;
    set({
      config: { ...config, projects: config.projects.map((p) => (p.id === id ? updated : p)) },
    });
  },

  async setProjectDivider(id, divider, label = null) {
    const updated = await api.projectSetDivider(id, divider, label);
    const config = get().config;
    if (!config) return;
    set({
      config: { ...config, projects: config.projects.map((p) => (p.id === id ? updated : p)) },
    });
  },

  async moveProject(id, spaceId) {
    const updated = await api.projectMove(id, spaceId);
    const config = get().config;
    if (!config) return;
    const next: Config = {
      ...config,
      projects: config.projects.map((p) => (p.id === id ? updated : p)),
    };
    set({ config: next });
    // 工程搬走了，当前空间就不该再选中它
    if (get().currentProjectId === id && get().currentSpaceId !== spaceId) {
      const fallback = projectsOf(next, get().currentSpaceId)[0]?.id ?? null;
      set({ currentProjectId: fallback, scan: null, memory: null, expanded: new Set() });
      if (fallback) {
        void get().loadScan(fallback);
        if (get().listView === "memory") void get().loadMemory(fallback);
      }
    }
  },

  async arrangeProjects(spaceId, items) {
    const config = get().config;
    if (!config) return;
    // 乐观更新：拖完立刻落位，不等 IPC。只重排该空间的工程，别的空间在数组里的位置保持不变
    const byId = new Map(config.projects.map((p) => [p.id, p]));
    const queue = items.flatMap((it) => {
      const p = byId.get(it.id);
      if (!p || p.spaceId !== spaceId) return [];
      return [{ ...p, divider: it.divider, dividerLabel: it.divider ? it.label : null }];
    });
    let k = 0;
    const projects = config.projects.map((p) =>
      p.spaceId === spaceId ? (queue[k++] ?? p) : p,
    );
    const next = { ...config, projects };
    set({ config: next });
    try {
      await api.projectReorder(spaceId, items);
    } catch (e) {
      // 落盘失败时 Rust 侧已回滚，前端也退回去，免得列表停在一个磁盘上不存在的顺序。
      // 期间配置若已被别的操作换掉，就不拿旧快照去盖它
      if (get().config === next) set({ config });
      throw e;
    }
  },

  async refreshHealth() {
    const health = await api.projectHealth();
    set({ brokenIds: new Set(health.filter((h) => !h.exists).map((h) => h.id)) });
  },
}));

type GetFn = () => AppState;
type SetFn = (partial: Partial<AppState>) => void;

function commitTabs(set: SetFn, tabs: Tab[], activeKey: string | null) {
  set({ tabs, activeKey });
  persistTabs(tabs, activeKey);
}

/**
 * 把一个标签放进标签栏并激活。已开着 → 切过去（固定打开时顺手转正）；
 * 预览打开且已有预览位 → 原位替换；其余 → 插在当前标签右边，新开的就在眼前。
 */
function placeTab(set: SetFn, get: GetFn, tab: Tab) {
  const { tabs, activeKey } = get();
  const i = tabs.findIndex((t) => t.key === tab.key);
  let next = tabs;
  if (i >= 0) {
    if (!tab.preview && tabs[i].preview) {
      next = tabs.map((t, j) => (j === i ? { ...t, preview: false } : t));
    }
  } else {
    next = tabs.slice();
    const slot = tab.preview ? tabs.findIndex((t) => t.preview) : -1;
    if (slot >= 0) {
      next[slot] = tab;
    } else {
      const at = tabs.findIndex((t) => t.key === activeKey);
      next.splice(at < 0 ? tabs.length : at + 1, 0, tab);
    }
  }
  commitTabs(set, next, tab.key);
}

/**
 * 让栏 1 / 栏 2 跟到这篇文档：必要时切空间与工程，并展开它所在的目录链 ——
 * 否则切到别的工程的标签时左边还停在上一个工程，看不出自己在哪。
 */
function revealDoc(set: SetFn, get: GetFn, projectId: string, rel: string) {
  const cfg = get().config;
  const proj = cfg?.projects.find((p) => p.id === projectId);
  if (!proj) return;
  if (get().currentProjectId !== projectId) switchProject(set, get, proj.spaceId, projectId);
  const chain = dirChain(rel);
  const expanded = get().expanded;
  if (chain.some((d) => !expanded.has(d))) {
    const next = new Set(expanded);
    for (const d of chain) next.add(d);
    set({ expanded: next });
    saveExpanded(set, get, projectId, next);
  }
}

/** 栏 1 / 栏 2 换到另一个工程（标签带过去的，不是用户点的）：清单与记忆都重拉。 */
function switchProject(set: SetFn, get: GetFn, spaceId: string, projectId: string) {
  const cfg = get().config;
  const prevSpace = get().currentSpaceId;
  // 标签不等扫描完就切：正文只认 (projectId, rel)，不必等清单
  set({
    currentSpaceId: spaceId,
    currentProjectId: projectId,
    scan: null,
    memory: null,
    expanded: new Set(cfg?.uiState.expandedDirs[projectId] ?? []),
  });
  void api.uiStatePatch({ lastSpaceId: spaceId, lastProjectId: projectId });
  touchRecent(set, get, projectId);
  // 跟着标签换了空间，「全部工程」要换成新空间的
  if (spaceId !== prevSpace) {
    set({ spaceScans: {} });
    if (get().spaceAll) void get().loadSpaceScans();
  }
  void get().loadScan(projectId);
  if (get().listView === "memory") void get().loadMemory(projectId);
}

/** 右侧目录 / 标注面板此刻是否出现：专注模式、明确收起、自动收起（未临时展开）都会藏起它。 */
export function tocVisible(s: AppState): boolean {
  const peek = s.activeKey !== null && s.tocPeekKey === s.activeKey;
  return !s.focusMode && !s.tocHidden && (!s.tocAuto || peek);
}

/** 把工程记到「最近」的最前面。切换器靠它把常用的几个置顶。 */
function touchRecent(set: SetFn, get: GetFn, projectId: string) {
  const cur = get().recentProjects;
  if (cur[0] === projectId) return;
  const next = [projectId, ...cur.filter((id) => id !== projectId)].slice(0, 8);
  set({ recentProjects: next });
  void api.uiStatePatch({ recentProjects: next });
}

/** 让栏 1 / 栏 2 跟到一条记忆所在的工程。 */
function revealMemory(set: SetFn, get: GetFn, projectId: string) {
  const proj = get().config?.projects.find((p) => p.id === projectId);
  if (proj && get().currentProjectId !== projectId) switchProject(set, get, proj.spaceId, projectId);
}

/**
 * 目录展开状态落盘，同时改内存里的配置快照 —— 切到别的工程的标签再切回来时，
 * 展开状态从快照里恢复，快照不跟着改就会退回启动时的样子。
 */
function saveExpanded(set: SetFn, get: GetFn, projectId: string, expanded: Set<string>) {
  const dirs = [...expanded];
  const config = get().config;
  if (config) {
    const expandedDirs = { ...config.uiState.expandedDirs, [projectId]: dirs };
    set({ config: { ...config, uiState: { ...config.uiState, expandedDirs } } });
  }
  void api.uiStatePatch({ expandedDirs: [projectId, dirs] });
}

/** 工程被卸载后，开在它上面的标签一并关掉；当前标签没了就落到最近的邻居。 */
function dropTabs(set: SetFn, get: GetFn, gone: (projectId: string) => boolean) {
  const { tabs, activeKey } = get();
  const dead = (t: Tab) => !t.externalDir && gone(t.projectId);
  if (!tabs.some(dead)) return;
  const next = tabs.filter((t) => !dead(t));
  if (next.some((t) => t.key === activeKey)) {
    commitTabs(set, next, activeKey);
    return;
  }
  const i = tabs.findIndex((t) => t.key === activeKey);
  const fallback =
    tabs.slice(i + 1).find((t) => !dead(t)) ?? tabs.slice(0, Math.max(i, 0)).reverse().find((t) => !dead(t));
  commitTabs(set, next, null);
  if (fallback) get().activateTab(fallback.key);
}

/**
 * 挂父目录吸收了子工程：开在子工程上的标签换算成父工程里的路径，而不是直接关掉。
 * Rust 对落盘的那份做了同样的换算；这里改的是内存里正开着的。
 */
function remapAbsorbed(set: SetFn, get: GetFn, before: Config | null, after: Config) {
  const alive = new Set(after.projects.map((p) => p.id));
  const { tabs, activeKey } = get();
  if (tabs.every((t) => t.externalDir || alive.has(t.projectId))) return;
  let active = activeKey;
  const seen = new Set<string>();
  const next: Tab[] = [];
  for (const t of tabs) {
    let tab = t;
    if (!t.externalDir && !alive.has(t.projectId)) {
      const old = before?.projects.find((p) => p.id === t.projectId);
      const parent = old && after.projects.find((p) => isUnder(old.path, p.path));
      if (!old || !parent) continue;
      const prefix = old.path.slice(parent.path.length).split(/[\\/]/).filter(Boolean).join("/");
      const rel = prefix ? `${prefix}/${t.rel}` : t.rel;
      tab = { ...t, key: tabKey(parent.id, rel), projectId: parent.id, rel };
      if (t.key === activeKey) active = tab.key;
    }
    // 父工程里可能已经开着同一篇
    if (seen.has(tab.key)) continue;
    seen.add(tab.key);
    next.push(tab);
  }
  commitTabs(set, next, active && seen.has(active) ? active : (next[0]?.key ?? null));
}

/** child 是否就是 parent 或在它之下。只比较路径字符串，两边都是 Rust 存的 canonical 路径。 */
function isUnder(child: string, parent: string): boolean {
  return child === parent || (child.startsWith(parent) && /[\\/]/.test(child.charAt(parent.length)));
}

/**
 * 挂载成功之后的收尾。挂父目录会把已挂载的子工程吸收掉，
 * 本地拼接 config 会漏掉被移除的那些，所以整份重拉。
 * 当前工程若被吸收了，就切到新挂的这个；空间原本是空的也选上它，回到阅读时不会看到空栏。
 */
async function afterMount(set: SetFn, get: GetFn, spaceId: string, added: Project[]) {
  const before = get().config;
  const config = await api.configGet();
  set({ config });
  remapAbsorbed(set, get, before, config);
  adoptExternal(set, get, added);
  const cur = get().currentProjectId;
  const alive = cur !== null && config.projects.some((p) => p.id === cur);
  if (!alive) {
    const fallback =
      get().currentSpaceId === spaceId
        ? (added[0]?.id ?? null)
        : (projectsOf(config, get().currentSpaceId)[0]?.id ?? null);
    get().selectProject(fallback);
  }
}

/**
 * 临时查看的文档所在的目录被挂成了工程：同目录下的几篇一起转成普通文档，
 * 标签原位不动，只是 key 变了。放在挂载收尾里而不是「挂载这个目录」按钮里，
 * 是因为挂载可能要等用户在确认框里点头之后才发生，那时按钮的调用早已返回。
 */
function adoptExternal(set: SetFn, get: GetFn, added: Project[]) {
  const byDir = new Map(added.map((p) => [p.path, p]));
  const { tabs, activeKey } = get();
  if (!tabs.some((t) => t.externalDir && byDir.has(t.externalDir))) return;
  let active: string | null = null;
  const next = tabs.map((t) => {
    const proj = t.externalDir ? byDir.get(t.externalDir) : undefined;
    if (!proj) return t;
    const key = tabKey(proj.id, t.rel);
    if (t.key === activeKey) active = key;
    return { ...t, key, projectId: proj.id, externalDir: undefined };
  });
  if (active) {
    // 当前标签也转了：经 activateTab 走一遍，让栏 1 / 栏 2 跟到新工程上
    commitTabs(set, next, null);
    get().activateTab(active);
  } else {
    commitTabs(set, next, activeKey);
  }
}

/** 确认框里的条目处理完一项之后：还有东西要看就留着，全处理完了自动关。 */
function settleReview(set: SetFn, next: MountReview) {
  const empty = next.pending.length + next.elsewhere.length + next.failed.length === 0;
  set({ mountReview: empty ? null : next });
}

/**
 * 窗口重新获焦时刷新当前工程。
 *
 * 这是文件监听的替代品。监听全部工程根意味着注册时把 node_modules / .venv 连同软链
 * 整棵走一遍，冷启动因此卡几十秒；而阅读器需要的只是「切回来时是新的」。
 * 正文自身的外部改动由 ContentPane 轮询 mtime 处理。
 */
export function watchWindowFocus(): () => void {
  let last = 0;
  const handler = () => {
    // 焦点在 webview 内部元素间移动也会触发，1 秒内只刷一次
    const now = Date.now();
    if (now - last < 1000) return;
    last = now;
    useStore.getState().refreshCurrent();
  };
  // visibilitychange 兜底：窗口从隐藏（最小化 / 切桌面）回来时 webview 不一定收到 focus
  const onVisible = () => document.visibilityState === "visible" && handler();
  window.addEventListener("focus", handler);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    window.removeEventListener("focus", handler);
    document.removeEventListener("visibilitychange", onVisible);
  };
}

/**
 * 关掉当前标签（⌘W）。弹框开着时不动：用户多半以为自己在关弹框，
 * 背后的标签没了会很意外。
 */
export function closeActiveTab() {
  const s = useStore.getState();
  if (s.spacesOpen || s.settingsOpen || s.paletteOpen || s.picker || s.mountReview) return;
  if (s.activeKey) s.closeTab(s.activeKey);
}

/**
 * macOS 菜单里的「关闭标签页」。⌘W 被菜单先消费了，前端只能从这个事件拿到它，见 menu.rs。
 */
export function watchMenu(): () => void {
  const un = listen("close-tab", closeActiveTab);
  return () => {
    void un.then((f) => f());
  };
}

/**
 * 系统「打开方式」的接线。Rust 把文件排进队列后发一次 `open-file`，这里收到就去取。
 * 配置尚未就绪时不取：boot 结束会取一次，队列里的东西不会丢。
 */
export function watchOpenedFiles(): () => void {
  const drain = () => {
    if (!useStore.getState().config) return;
    api
      .openPending()
      .then((targets) => useStore.getState().handleOpened(targets))
      .catch((e) => useStore.getState().notify(errText(e)));
  };
  const un = listen("open-file", drain);
  return () => {
    void un.then((f) => f());
  };
}

/** 主题落到 <html data-theme>，CSS 变量全靠它切换。 */
function applyTheme(mode: ThemeMode) {
  const dark =
    mode === "dark" ||
    (mode === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  // 同步进 store：mermaid 等「非 CSS 能解决」的渲染要靠它重绘
  useStore.setState({ dark });
}

/** 跟随系统主题变化（仅当 settings.theme === "system"）。 */
export function watchSystemTheme() {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const handler = () => {
    const mode = useStore.getState().config?.settings.theme ?? "system";
    if (mode === "system") applyTheme("system");
  };
  mq.addEventListener("change", handler);
  return () => mq.removeEventListener("change", handler);
}
