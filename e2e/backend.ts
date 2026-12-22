/**
 * 假后端：在页面里顶替 Tauri 的 IPC。
 *
 * 只喂固定数据，不模拟 Rust 的行为 —— 那部分由 `cargo test` 负责，两边的接口由 tests/contracts/ipc.test.ts 核对。
 * 没有登记的命令会抛错并让用例失败，免得界面悄悄拿到 null 还显得正常。
 */
import type { Config, DocMeta, ScanResult, SearchHit } from "../src/types";

export interface Fixture {
  config: Config;
  scan: ScanResult;
  docs: Record<string, string>;
  hits: SearchHit[];
  lang: "en" | "zh-CN";
  /** 命令名 → 抛给前端的错误 */
  fail: Record<string, string>;
}

export interface Call {
  cmd: string;
  args: Record<string, unknown>;
}

declare global {
  interface Window {
    __calls: Call[];
    __unhandled: string[];
  }
}

const NOW = Math.floor(Date.now() / 1000);

export const ARCHITECTURE = `# Architecture overview

Atlas is made of three services that share one database.

## Components

| Service | Language | Owner |
|---|---|---|
| gateway | Rust | Platform |
| worker | Rust | Data |

## Request flow

\`\`\`rust
fn main() {
    println!("hello");
}
\`\`\`

\`\`\`mermaid
flowchart LR
  A[Client] --> B[Gateway]
\`\`\`

See the [runbook](./deploy.md), the [setup script](../setup.command) and [our site](https://example.com/atlas).

## Storage

PostgreSQL with daily backups.
`;

const DOCS: Record<string, string> = {
  "README.md": "# Atlas API\n\nStart here.\n",
  "docs/architecture.md": ARCHITECTURE,
  "docs/deploy.md": "# Deployment runbook\n\nRoll forward, never back.\n",
};

export function fixture(): Fixture {
  const meta = (rel: string, title: string, ago: number): DocMeta => ({ rel, title, mtime: NOW - ago, size: 2000 });
  const readme = meta("README.md", "Atlas API", 300);
  const arch = meta("docs/architecture.md", "Architecture overview", 9000);
  const deploy = meta("docs/deploy.md", "Deployment runbook", 90000);
  const project = (id: string, name: string) => ({
    id,
    spaceId: "s1",
    name,
    path: `/Users/demo/code/${name}`,
    excludeDirs: [],
    color: "" as const,
    divider: false,
    dividerLabel: null,
    addedAt: NOW,
  });
  return {
    lang: "en",
    fail: {},
    docs: { ...DOCS },
    scan: {
      flat: [readme, arch, deploy],
      tree: { name: "", rel: "", files: [readme], dirs: [{ name: "docs", rel: "docs", dirs: [], files: [arch, deploy] }] },
      entry: "README.md",
    },
    hits: [
      {
        projectId: "p1",
        projectName: "atlas-api",
        rel: "docs/deploy.md",
        title: "Deployment runbook",
        score: 10,
        line: 3,
        before: "",
        matched: "Roll",
        after: " forward, never back.",
      },
    ],
    config: {
      version: 3,
      spaces: [
        { id: "s1", name: "Work", createdAt: 1 },
        { id: "s2", name: "Open source", createdAt: 2 },
      ],
      projects: [project("p1", "atlas-api"), project("p2", "atlas-web")],
      settings: {
        theme: "light",
        language: "en",
        excludeDirs: ["node_modules", "dist"],
        useGitignore: false,
        defaultListMode: "flat",
        fontSize: 15,
        contentWidth: 760,
        editor: "code",
        memory: { agents: ["claude", "codex"], subDirs: true, worktrees: false, showIndex: true, claudeDir: null },
        refPath: "absolute",
      },
      uiState: {
        lastSpaceId: "s1",
        lastProjectId: "p1",
        tabs: [{ projectId: "p1", rel: "docs/architecture.md", title: "Architecture overview", preview: false }],
        activeTab: 0,
        sidebarCollapsed: false,
        listModeByProject: {},
        expandedDirs: {},
        columnWidths: [],
        scrollByDoc: {},
        marksByDoc: {},
        readByDoc: {},
        recentProjects: ["p1", "p2"],
      },
    },
  };
}

/** 在页面里执行，不能引用外面的变量。 */
export function install(fx: Fixture): void {
  window.__calls = [];
  window.__unhandled = [];
  const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  const mtime = Math.floor(Date.now() / 1000) - 9000;
  const home = { dir: "~/.claude", source: "default" };
  type Args = Record<string, never> & { patch: object };

  const handlers: Record<string, (a: Args) => unknown> = {
    config_get: () => clone(fx.config),
    ui_language: () => fx.lang,
    platform: () => "macos",
    settings_patch: (a) => {
      Object.assign(fx.config.settings, a.patch);
      return clone(fx.config);
    },
    ui_state_patch: () => null,
    doc_scan: () => clone(fx.scan),
    doc_read: (a) => {
      const text = fx.docs[a.rel];
      if (text === undefined) throw `File not found: ${String(a.rel)}`;
      return { rel: a.rel, title: /^# (.*)$/m.exec(text)?.[1] ?? a.rel, text, mtime };
    },
    doc_mtime: () => mtime,
    open_pending: () => [],
    read_state_update: () => null,
    mark_add: () => null,
    mark_update: () => null,
    marks_list: () => [],
    search_docs: () => clone(fx.hits),
    open_project_file: () => false,
    link_resolve: () => null,
    asset_resolve: () => ({ status: "missing" }),
    doc_ref_path: (a) => `/Users/demo/code/atlas-api/${String(a.rel)}`,
    clipboard_write: () => null,
    project_health: () => fx.config.projects.map((p) => ({ id: p.id, exists: true })),
    memory_claude_home: () => home,
    memory_scan: (a) => ({ projectId: a.projectId, items: [], instructions: [], sources: [], claudeHome: home, checkedAt: mtime }),
    print_ready: () => null,
    "plugin:event|listen": () => 1,
    "plugin:event|unlisten": () => null,
    "plugin:opener|open_url": () => null,
  };

  let id = 0;
  Object.assign(window, {
    __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback: () => ++id,
      unregisterCallback: () => {},
      convertFileSrc: (p: string, scheme: string) => `${scheme}://localhost/${encodeURIComponent(p)}`,
      // eslint-disable-next-line @typescript-eslint/require-await -- 真的 invoke 也返回 Promise，抛错要变成 reject
      invoke: async (cmd: string, args?: Args) => {
        window.__calls.push({ cmd, args: args ?? {} });
        if (fx.fail[cmd]) throw fx.fail[cmd];
        const h = handlers[cmd];
        if (h) return h(args ?? ({} as Args));
        window.__unhandled.push(cmd);
        throw `No fake for ${cmd}. Add it to e2e/backend.ts.`;
      },
    },
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
  });
}
