<p align="center">
  <img src="src-tauri/icons/128x128.png" width="96" height="96" alt="Readout">
</p>

<h1 align="center">Readout</h1>

<p align="center">
  给开发者的本地优先 Markdown 阅读器。<br>
  把多个工程目录挂载进来，在一个窗口里读完它们的文档。
</p>

<p align="center">
  <a href="https://github.com/cinsondev/readout/actions/workflows/ci.yml"><img src="https://github.com/cinsondev/readout/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/cinsondev/readout/releases"><img src="https://img.shields.io/github/v/release/cinsondev/readout?include_prereleases" alt="Release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/cinsondev/readout" alt="MIT License"></a>
</p>

<p align="center">
  <a href="./README.md">English</a> ·
  <b>简体中文</b> ·
  <a href="./README.ja.md">日本語</a>
</p>

---

开发者手边通常散落着十几个仓库，每个里面都有几十篇 Markdown：README、设计文档、ADR、运行手册，还有 AI coding agent 写下的记忆文件。Readout 把它们挂到同一个三栏窗口里，按**空间 → 工程 → 文档**组织，配上全文搜索、多标签页、高亮批注和阅读进度，读文档不必再在编辑器和文件管理器之间来回切换。

所有内容都留在本机，不上传，也不建索引库。Readout 只读你的文档：不碰代码，也不写 agent 的记忆文件。

> [!NOTE]
> 界面有英文和简体中文两种，默认跟随系统语言，可在「设置 → 外观」里切换。欢迎[贡献其他语言](./CONTRIBUTING.zh-CN.md#翻译)。

## 名字由来

readout 原指仪器上读出来的数。你不会拆开机器看电路，只看读数。

AI 辅助编程也是这样：代码是机器内部，计划、设计、总结和 agent 的记忆是读数。Readout 就是读这一层的地方。

## 特性

### 组织与浏览

- **挂载即读。** 选一个目录，整棵树都挂上。挂载范围不嵌套：挂父目录会吸收它下面已挂载的工程（先问你再动手），同一个文件不会被扫两遍、搜出两份。monorepo 可以用「拆分挂载」拆成几个并列工程。
- **空间。** 把相关的工程归到一个空间。空间是你当前的上下文，也是搜索的默认范围。工程可以设颜色、拖动排序、分到有名字的组里。
- **空间 / 工程切换框。** 工程列表不常驻。按 <kbd>⌘O</kbd> 弹出双栏切换框，支持跨空间搜索；想要常驻也可以把工程列表钉成侧栏。
- **全部工程。** 把空间里所有工程的文档合成一张清单，按修改时间倒序。「我刚才在弄什么」一眼可见。
- **多标签页。** 单击预览、双击固定，与 VS Code 一致。标签和滚动位置重启后都还在。
- **始终是新的，但没有文件监听。** 窗口重新获得焦点时重扫当前工程；打开的文档每 3 秒检查一次，变了就原地重读并保留滚动位置。

### 阅读

- **高保真渲染。** GitHub 风格 Markdown、Shiki 代码高亮、Mermaid 图表（可全屏、可复制为图片）、front matter 卡片、`[[维基链接]]`、经过净化的内联 HTML，宽表格会冻结首列。
- **链接都能点。** 相对 `.md` 链接在应用内打开，指向另一个已挂载工程的链接和图片也能解析。外链交给系统浏览器。悬停链接可以预览目标文档。
- **高亮与批注。** 选中文字即可用四种颜色高亮并附上批注。锚点存的是文本而不是 DOM 位置，文件被外部改动后仍能重新定位。
- **复制给 agent。** 把高亮复制成「`路径:行号` + 引用原文 + 你的批注」，直接贴给 coding agent。批量复制时有「修改 / 提问 / 上下文」三档指令。
- **阅读进度。** 打开即标记「在读」，滚到底标记「读完」。
- **页内查找。** <kbd>⌘F</kbd>，支持大小写、全字、正则。
- **导出 PDF。** <kbd>⌘P</kbd> 导出当前文档，高亮、图表都在，并带页码。
- **在编辑器中打开。** <kbd>⌘E</kbd> 用 VS Code、Cursor、Zed、Sublime Text 或你指定的任意命令打开当前文档。

### 搜索

- **<kbd>⌘K</kbd> 全文搜索。** 并行内存扫描加子串匹配，中文两字词也能直接命中。默认只搜当前空间；标题、正文、文件名三个字段可以分别开关。
- **同一个入口还能搜高亮批注和 agent 记忆。**

### agent 记忆

把文档列表切到「记忆」，就能读到 AI agent 为这个工程写下的东西：Claude Code 在 `~/.claude/projects/…/memory/` 下的记忆，以及仓库里的说明文件（`CLAUDE.md`、`AGENTS.md`、`GEMINI.md`、`.cursor/rules`）。只做列出和阅读，修改交给编辑器或 agent。

### 隐私与安全

- webview 只能凭「工程 id + 相对路径」访问文件。`..` 和指向挂载目录之外的软链都在 Rust 侧被拒绝，也没有引入 Tauri 的 `fs` 插件。
- 指向脚本、程序等可能被执行的文件的链接不会直接打开，只在文件管理器里显示。
- 阅读文档不需要联网。文档里嵌入的网络图片会由 webview 按原样加载。

## 安装

从 [Releases](https://github.com/cinsondev/readout/releases) 下载对应平台的安装包。

| 平台 | 安装包 |
|------|--------|
| macOS（Apple Silicon / Intel） | `.dmg` |
| Windows 10 / 11 | `.msi` 或 `-setup.exe` |
| Linux | `.deb`、`.rpm`、`.AppImage` |

- **macOS：** 安装包暂未做代码签名。首次打开会被系统拦下，请到「系统设置 → 隐私与安全性」点「仍要打开」，或执行 `xattr -dr com.apple.quarantine /Applications/Readout.app`。
- **Windows：** Readout 使用系统的 WebView2 运行时，Windows 11 自带，Windows 10 大多也已装好。既没有它又不能联网的机器，请先安装微软官方的 [WebView2 Evergreen Standalone Installer](https://developer.microsoft.com/microsoft-edge/webview2/)。

## 快捷键

Windows 和 Linux 上，<kbd>⌘</kbd> 对应 <kbd>Ctrl</kbd>，<kbd>⌥</kbd> 对应 <kbd>Alt</kbd>。

| 快捷键 | 作用 |
|--------|------|
| <kbd>⌘K</kbd> | 搜索文档、高亮批注、记忆和工程名 |
| <kbd>⌘O</kbd> | 切换空间 / 工程 |
| <kbd>⌘F</kbd> | 页内查找 |
| <kbd>⌘E</kbd> | 在编辑器中打开 |
| <kbd>⌘P</kbd> | 导出 PDF |
| <kbd>⌘B</kbd> / <kbd>⌥⌘B</kbd> | 收起或展开左侧栏 / 右侧面板 |
| <kbd>⌘.</kbd> | 专注阅读 |
| <kbd>⇧⌘M</kbd> | 右侧面板在目录与标注之间切换 |
| <kbd>⌘1</kbd> – <kbd>⌘9</kbd>、<kbd>⌃Tab</kbd> | 切换标签页 |
| <kbd>⌘W</kbd> | 关闭标签页 |
| <kbd>⌘=</kbd> / <kbd>⌘-</kbd> / <kbd>⌘0</kbd> | 缩放正文字号 |
| <kbd>⌘,</kbd> | 设置 |

## 从源码构建

需要：[Rust](https://rustup.rs/) stable、[Node.js](https://nodejs.org/) 20.19+、[pnpm](https://pnpm.io/)，Linux 上还要装 [Tauri 系统依赖](https://tauri.app/start/prerequisites/#linux)。

```bash
pnpm install
pnpm tauri dev      # 开发运行，带热重载
pnpm tauri build    # 打包分发版
```

## 技术栈

Tauri 2 · Rust · React 19 · TypeScript · Vite · zustand · react-markdown · Shiki · Mermaid

读代码之前值得先知道的几个设计决定：

- **配置的真源在 Rust。** 所有写操作都经过同一个函数，原子落盘，失败时回滚内存。前端不持久化任何东西。
- **命令层是薄层**，业务逻辑都在 domain 模块里，所以端到端测试不用起 webview 就能覆盖整条链路。
- **搜索是并行内存扫描**，不是索引。在这个语料量级（几百篇、几 MB）下足够快，也避开了分词器对中文短词的限制。

## 参与贡献

欢迎提 Issue 和 PR，中英文都可以。现有代码注释以中文为主，新注释中英文都可以。开发环境、约定和需要守住的不变量见 [CONTRIBUTING.zh-CN.md](./CONTRIBUTING.zh-CN.md)；[ARCHITECTURE.md](./docs/ARCHITECTURE.md) 是最详细的架构说明。

## 许可证

[MIT](./LICENSE)
