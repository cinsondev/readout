/**
 * IPC 封装层。前端任何地方都不直接调 `invoke` —— 全部经过这里，
 * 好处是命令名和参数类型只在一处定义，Rust 侧改签名时 tsc 会在这里报错，
 * 而不是散落在各个组件里等运行时才炸。
 */
import { invoke } from "@tauri-apps/api/core";

import type {
  AddManyResult,
  AssetResolved,
  ClaudeHome,
  Config,
  Discovery,
  DocContent,
  LinkTarget,
  Mark,
  MarkHit,
  MemoryDoc,
  MemoryHit,
  MemoryScan,
  OpenTarget,
  Project,
  ProjectHealth,
  ProjectOrder,
  ScanResult,
  SearchFields,
  SearchHit,
  SettingsPatch,
  Space,
  SpacePatch,
  UiPatch,
} from "../types";

export const api = {
  configGet: () => invoke<Config>("config_get"),

  /** 当前平台，决定系统栏两侧给窗口按钮留白的方向。 */
  platform: () => invoke<string>("platform"),

  /** 生效的界面语言（"en" / "zh-CN"），「跟随系统」已由 Rust 换算好。 */
  uiLanguage: () => invoke<string>("ui_language"),

  settingsPatch: (patch: SettingsPatch) => invoke<Config>("settings_patch", { patch }),

  spaceAdd: (name: string) => invoke<Space>("space_add", { name }),

  /** 删除空间。组内工程一并取消挂载（不删磁盘文件）。 */
  spaceRemove: (id: string) => invoke<void>("space_remove", { id }),

  spaceUpdate: (id: string, patch: SpacePatch) =>
    invoke<Space>("space_update", { id, patch }),

  spaceReorder: (ids: string[]) => invoke<void>("space_reorder", { ids }),

  /** 扫一个目录，给出值得单独挂载的候选文档簇（有时间预算，超时会标 truncated）。 */
  clusterDiscover: (path: string) => invoke<Discovery>("cluster_discover", { path }),

  /**
   * 挂载目录的唯一入口，单选多选都走它。逐个独立处理，没挂上的各有去向（见 AddManyResult）。
   * absorb = 用户已确认并入已挂载的工程；默认不并入，只在 pending 里报告。
   */
  projectAddMany: (spaceId: string, paths: string[], absorb = false) =>
    invoke<AddManyResult>("project_add_many", { spaceId, paths, absorb }),

  /** 把工程移到另一个空间。id 不变，阅读位置与折叠状态都跟着走。 */
  projectMove: (id: string, spaceId: string) =>
    invoke<Project>("project_move", { id, spaceId }),

  projectRemove: (id: string) => invoke<void>("project_remove", { id }),

  projectRename: (id: string, name: string) =>
    invoke<Project>("project_rename", { id, name }),

  /** 设置工程强调色（栏 1 文件夹图标着色）。空串 = 清除自定义色。 */
  projectSetColor: (id: string, color: string) =>
    invoke<Project>("project_set_color", { id, color }),

  /** 栏 1 里这个工程上方的分割线。 */
  projectSetDivider: (id: string, divider: boolean, label: string | null = null) =>
    invoke<Project>("project_set_divider", { id, divider, label }),

  /** 空间内排序，连同分组标记一起落盘：只重排该空间的工程，别的空间不受影响。 */
  projectReorder: (spaceId: string, items: ProjectOrder[]) =>
    invoke<void>("project_reorder", { spaceId, items }),

  /** 重新定位源目录（源目录被移动后用，保留项目 id 与 UI 状态）。 */
  projectSetPath: (id: string, path: string) =>
    invoke<Project>("project_set_path", { id, path }),

  projectHealth: () => invoke<ProjectHealth[]>("project_health"),

  uiStatePatch: (patch: UiPatch) => invoke<void>("ui_state_patch", { patch }),

  docScan: (projectId: string, force = false) =>
    invoke<ScanResult>("doc_scan", { projectId, force }),

  docRead: (projectId: string, rel: string) =>
    invoke<DocContent>("doc_read", { projectId, rel }),

  /** 一篇文档当前的修改时间。正文打开期间轮询它，变了才重读。 */
  docMtime: (projectId: string, rel: string) =>
    invoke<number>("doc_mtime", { projectId, rel }),

  /** 在 Finder 中定位。打开动作在 Rust 侧执行，前端拿不到绝对路径。 */
  revealInFinder: (projectId: string, rel?: string) =>
    invoke<void>("reveal_in_finder", { projectId, rel: rel ?? null }),

  /** 复制绝对路径到剪贴板。路径解析与写入都在 Rust 侧，绝对路径不出进程。 */
  copyAbsPath: (projectId: string, rel?: string) =>
    invoke<void>("copy_abs_path", { projectId, rel: rel ?? null }),

  /**
   * 全文搜索。projectId / spaceId 都为空则搜全部工程；projectId 优先。
   * fields 控制匹配标题/正文/文件名，省略则三者都搜。
   */
  searchDocs: (
    query: string,
    opts?: { projectId?: string; spaceId?: string; fields?: SearchFields; limit?: number },
  ) =>
    invoke<SearchHit[]>("search_docs", {
      query,
      projectId: opts?.projectId ?? null,
      spaceId: opts?.spaceId ?? null,
      fields: opts?.fields ?? null,
      limit: opts?.limit ?? null,
    }),

  /** 用系统默认应用打开项目内的非 markdown 文件。返回 false 表示它可能会被执行，只在文件管理器里定位了。 */
  openProjectFile: (projectId: string, rel: string) =>
    invoke<boolean>("open_project_file", { projectId, rel }),

  /** 用设置里的编辑器打开文档，可带行号；未设置编辑器则交给系统默认应用。 */
  openInEditor: (projectId: string, rel: string, line?: number) =>
    invoke<void>("open_in_editor", { projectId, rel, line: line ?? null }),

  /** 解析文档里的链接落在哪个已挂载工程（跨簇链接靠它）。 */
  linkResolve: (projectId: string, fromRel: string, target: string) =>
    invoke<LinkTarget | null>("link_resolve", { projectId, fromRel, target }),

  /** 图片落在哪：越出挂载点、写成绝对路径、按约定路径没找到时来问。 */
  assetResolve: (projectId: string, fromRel: string, target: string) =>
    invoke<AssetResolved>("asset_resolve", { projectId, fromRel, target }),

  /** 取走系统「打开方式」送来、尚未处理的文件。队列是真源，`open-file` 事件只是来拿的信号。 */
  openPending: () => invoke<OpenTarget[]>("open_pending"),

  /** 「复制给 agent」用的文档路径，形式按设置（绝对 / 相对仓库根）在 Rust 侧算好。 */
  docRefPath: (projectId: string, rel: string) =>
    invoke<string>("doc_ref_path", { projectId, rel }),

  /** 纯文本进系统剪贴板。 */
  clipboardWrite: (text: string) => invoke<void>("clipboard_write", { text }),

  /** RGBA 位图进系统剪贴板。像素走原始二进制请求体，宽高放请求头。 */
  clipboardWriteImage: (rgba: Uint8Array, width: number, height: number) =>
    invoke<void>("clipboard_write_image", rgba, {
      headers: { "x-width": String(width), "x-height": String(height) },
    }),

  /** 范围内全部标注，按时间倒序。projectId 优先于 spaceId，都不传是全部。 */
  marksList: (opts?: { projectId?: string; spaceId?: string }) =>
    invoke<MarkHit[]>("marks_list", {
      spaceId: opts?.spaceId ?? null,
      projectId: opts?.projectId ?? null,
    }),

  /** 新增一条高亮。id 由前端生成，后端只校验与落盘。 */
  markAdd: (projectId: string, rel: string, mark: Mark) =>
    invoke<void>("mark_add", { projectId, rel, mark }),

  /** 改某条高亮的颜色与批注。note = null 表示清空批注。 */
  markUpdate: (
    projectId: string,
    rel: string,
    id: string,
    color: string,
    note: string | null,
  ) => invoke<void>("mark_update", { projectId, rel, id, color, note }),

  markRemove: (projectId: string, rel: string, id: string) =>
    invoke<void>("mark_remove", { projectId, rel, id }),

  /** 更新已读状态。done 一旦写入不回退(Rust 侧 remember_read 保证)。 */
  readStateUpdate: (projectId: string, rel: string, status: string, percent: number) =>
    invoke<void>("read_state_update", { projectId, rel, status, percent }),

  // ——— agent 记忆：只凭 (projectId, key) 访问，记忆文件的绝对路径不出 Rust ———

  /** 一个工程的全部记忆与说明文件。 */
  memoryScan: (projectId: string) => invoke<MemoryScan>("memory_scan", { projectId }),

  /** 生效的 Claude Code 配置目录与来源。 */
  memoryClaudeHome: () => invoke<ClaudeHome | null>("memory_claude_home"),

  /** 在 Rust 侧弹选择框指定配置目录（路径不经前端）；取消返回 null。 */
  memoryClaudeDirPick: () => invoke<Config | null>("memory_claude_dir_pick"),

  /** 恢复成按环境变量 / 默认目录找。 */
  memoryClaudeDirReset: () => invoke<Config>("memory_claude_dir_reset"),

  memoryRead: (projectId: string, key: string) =>
    invoke<MemoryDoc>("memory_read", { projectId, key }),

  /** ⌘K 的「记忆」范围。projectId / spaceId 规则同 searchDocs。 */
  memorySearch: (query: string, opts?: { projectId?: string; spaceId?: string; limit?: number }) =>
    invoke<MemoryHit[]>("memory_search", {
      query,
      projectId: opts?.projectId ?? null,
      spaceId: opts?.spaceId ?? null,
      limit: opts?.limit ?? null,
    }),

  memoryReveal: (projectId: string, key: string) =>
    invoke<void>("memory_reveal", { projectId, key }),

  memoryOpenInEditor: (projectId: string, key: string) =>
    invoke<void>("memory_open_in_editor", { projectId, key }),

  memoryCopyPath: (projectId: string, key: string) =>
    invoke<void>("memory_copy_path", { projectId, key }),

  /**
   * 导出 PDF。保存位置由 Rust 弹框询问，返回写好的文件名；用户取消返回 null。
   * 记忆没有正文里的 H1，标题与描述由调用方带上。
   */
  exportPdf: (
    projectId: string,
    rel: string,
    memory: boolean,
    title: string,
    description: string | null,
  ) => invoke<string | null>("export_pdf", { projectId, rel, memory, title, description }),

  /** 打印窗口专用：渲染完了（或失败原因），可以交给系统出 PDF。 */
  printReady: (error: string | null) => invoke<void>("print_ready", { error }),

  /** 在访达 / 资源管理器里显示刚导出的文件（路径由 Rust 记着）。 */
  exportReveal: () => invoke<void>("export_reveal"),
};

/** 把 Rust 抛回来的错误转成可展示的文案（Rust 侧 Error 序列化为裸字符串）。 */
export function errText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return String(e);
}
