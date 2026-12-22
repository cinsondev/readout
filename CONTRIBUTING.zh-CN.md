# 参与 Readout 开发

[English](./CONTRIBUTING.md) · **简体中文**

欢迎提 Issue 和 PR，中文英文都可以。这份文档说明开发环境、约定，以及让 Readout 保持安全和快速的几条规则。

## 开发环境

需要：

- [Rust](https://rustup.rs/) stable，含 `rustfmt`、`clippy`
- [Node.js](https://nodejs.org/) 20.19+（CI 用 22）与 [pnpm](https://pnpm.io/)
- Linux 还需装 [Tauri 系统依赖](https://tauri.app/start/prerequisites/#linux)

```bash
rustup component add rustfmt clippy
pnpm install
pnpm tauri dev
```

`pnpm tauri dev` 会起 Vite（1420 端口）和桌面窗口。`pnpm dev` 只起 Vite，普通浏览器里所有 `invoke` 都会失败，只适合调 CSS。

## 检查

一条命令跑完全部检查。CI 用的是同一个脚本，其中 Rust 检查在 Linux、macOS、Windows 上各跑一遍：

```bash
pnpm exec playwright install webkit chromium   # 只需一次，界面测试要用
pnpm verify
pnpm verify --fast                             # 几秒钟，每次 push 前也会自动跑
```

`pnpm install` 会装上 git 钩子：提交时检查暂存的文件，推送时跑快速检查。

每项检查防什么、怎么加新的，见 [docs/QUALITY.md](docs/QUALITY.md)（英文）。检查失败时修原因，不要放宽检查。修 bug 要带一条「不修就会失败」的测试。

用 coding agent 开发的话，让它先读 [AGENTS.md](AGENTS.md)。它写的代码由你负责，提 PR 前请自己过一遍。

## 约定

- **注释写「为什么」，不写「做什么」。** 记录取舍：为什么选这个方案、排除了哪个更显然的方案、改掉会出什么问题。现有注释以中文为主，新写的中英文都可以。
- 给用户看的文案都要走本地化，见[翻译](#翻译)。
- 日志与 `expect` 一律英文，方便贴进 issue。
- 提交信息中英文都可以，写清动机。

## 翻译

源语言是英文，随包带简体中文。

**前端**：代码里直接写英文 `tr("Open in {0}", editor)`，再到 `src/i18n/zh-CN.ts` 补同名的键和译文。漏了是类型错误；占位符不一致、键没人用，`pnpm test` 会报。

- `{0}` 是第一个参数，`{0|item|items}` 选单复数。
- `Confirm##inline` 里 `##` 之后是给译者的语境，不显示。

**Rust**：两种语言写在一处，占位符由编译器检查：

```rust
bail!("File not found: {rel}" | "文件不存在：{rel}");
let title = l10n!("Export PDF" | "导出 PDF");
```

拿不准英文怎么写时，先写个大概，并在 PR 里说明。

**加一种语言**：复制 `src/i18n/zh-CN.ts`，翻译后在 `src/i18n/index.ts` 登记。语言清单还出现在 `src-tauri/src/i18n.rs`、`src/types.ts` 和 `SettingsModal.tsx`。Rust 侧目前只支持两种语言，动手前请先开 issue，这部分我们一起扩展。

## 必须守住的规则

破坏这些规则的 PR 需要返工。完整的理由见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

### 文档不可信

挂载的可能是刚 clone 下来的陌生仓库。`[x](../../../.ssh/id_rsa)` 这样的链接不能读到目录外的文件，`[安装](./setup.command)` 不能运行任何东西。

- `scan::resolve_in_root(root, rel)` 是唯一的路径解析入口。它拒绝绝对路径和 `..`，canonicalize 之后再比较前缀，因此也挡住了指向外部的软链。
- 访问工程文件的命令只接受 `(project_id, rel)`，不接受前端传来的绝对路径。
- `open_project_file` 只打开 `launch.rs` 里列出的类型，其余只在文件管理器里显示。加类型之前，先确认三个平台都不会执行它。
- 不使用 Tauri 的 `fs` 插件。要读新的东西，加一个走 `resolve_in_root` 的命令。
- 文档里的 HTML 都要过 `src/markdown/Renderer.tsx` 的白名单，由 `Renderer.test.tsx` 覆盖。

### 配置的真源在 Rust

所有写操作走 `AppState::update()`：原子落盘，失败时回滚内存。前端不持久化任何东西，拿到的是 `config_get()` 的快照。

### 命令层是薄层

`commands.rs` 只做参数校验、调用 domain 模块、落盘。逻辑放在 `project.rs`、`scan.rs`、`search.rs` 这类模块里，这样 `e2e.rs` 不起 webview 就能测。

碰文件系统或写配置的命令用 `#[tauri::command(async)]`，否则会在主线程上执行，把窗口卡住。

新增一个命令要改四处：`commands.rs`、`lib.rs` 的 `generate_handler!`、`src/types.ts`、`src/api/index.ts`。只有 `src/api/index.ts` 调用 `invoke`。漏了哪处，契约测试会失败。

### 没有文件监听

监听全部工程意味着启动时遍历整棵目录树，要几十秒。Readout 在切换工程和窗口获焦时重扫，正文打开期间每 3 秒检查一次当前文档。

### 挂载范围不嵌套

已挂载工程里的目录不能再挂载；挂父目录会在询问后并入已挂载的子工程。嵌套等于同一批文件扫两遍、搜出两份。

### 前端状态

- 只有一个 zustand store，永远取具体字段：`useStore((s) => s.field)`，不要不带 selector 调用 `useStore()`。
- selector 不能返回新的数组或对象，在 zustand v5 里会无限循环。
- 颜色只在 `src/styles/tokens.css` 定义，组件里用 `var()`。
- Mermaid 的主题在 `initialize` 时就定了，切换主题必须重新初始化并重绘。Shiki 用 CSS 变量，两样都不需要。

## 文档

`README.md` 是英文原文，`README.zh-CN.md` 和 `README.ja.md` 是译本。改了其中一份，请尽量同步其余两份，或在 PR 里说明。

## 提 Issue

Bug 请写明操作系统、Readout 版本、复现步骤；和渲染有关的话，附一段最小的 Markdown。功能建议请描述你的实际场景，「我有 30 个工程，想按标签分组」比「加个标签功能」有用得多。

安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

## 许可证

提交贡献即表示你同意以 [MIT 许可证](LICENSE)授权你的代码。
