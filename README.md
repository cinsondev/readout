<p align="center">
  <img src="src-tauri/icons/128x128.png" width="96" height="96" alt="Readout">
</p>

<h1 align="center">Readout</h1>

<p align="center">
  A local-first Markdown reader for developers.<br>
  Mount your project folders and read all their docs in one window.
</p>

<p align="center">
  <a href="https://github.com/cinsondev/readout/actions/workflows/ci.yml"><img src="https://github.com/cinsondev/readout/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/cinsondev/readout/releases"><img src="https://img.shields.io/github/v/release/cinsondev/readout?include_prereleases" alt="Release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/cinsondev/readout" alt="MIT License"></a>
</p>

<p align="center">
  <b>English</b> ·
  <a href="./README.zh-CN.md">简体中文</a> ·
  <a href="./README.ja.md">日本語</a>
</p>

---

A developer usually has a dozen repositories lying around, each holding dozens of Markdown files: READMEs, design docs, ADRs, runbooks, and the memory files that AI coding agents write. Readout mounts them all into one three-pane window, organized as **space → project → document**, with full-text search, tabs, highlights and notes, and reading progress. No more bouncing between the editor and the file manager just to read.

Everything stays on your machine. Nothing is uploaded and no index database is built. Readout only reads your docs: it never touches your code and never writes to agent memory files.

> [!NOTE]
> The interface is available in English and Simplified Chinese. It follows your system language, and you can change it in Settings → Appearance. [Adding a language](./CONTRIBUTING.md#translations) is a welcome contribution.

## Why "Readout"

A readout is the number an instrument shows you. You don't open the machine to inspect its circuits; you read the dial.

AI-assisted coding works the same way. The code is the inside of the machine. Plans, designs, summaries and agent memory are the readout. This app is where you read that layer.

## Features

### Organize and browse

- **Mount and read.** Pick a folder and the whole tree is mounted. Mounts never nest: mounting a parent absorbs projects already mounted beneath it (after asking you), so no file is scanned or found twice. A monorepo can be split into sibling projects with "split mount".
- **Spaces.** Group related projects into a space. The space is your current context and the default scope of search. Projects can be colored, reordered by dragging, and put into named groups.
- **Space / project switcher.** Projects are not a permanent column. Press <kbd>⌘O</kbd> for a two-pane switcher with cross-space search, or pin the project list as a sidebar if you prefer.
- **All projects.** One list that merges the documents of every project in the space, newest first. "What was I just working on" at a glance.
- **Tabs.** Single click previews, double click pins, as in VS Code. Tabs and scroll positions survive a restart.
- **Always fresh, no file watcher.** The current project is rescanned when the window regains focus, and the open document is checked every 3 seconds and reloaded in place, keeping your scroll position.

### Read

- **Faithful rendering.** GitHub-flavored Markdown, Shiki syntax highlighting, Mermaid diagrams (fullscreen, copy as image), front matter cards, `[[wiki links]]`, sanitized inline HTML, and wide tables with a frozen first column.
- **Links that work.** Relative `.md` links open inside the app, including links and images that cross into another mounted project. External links go to your browser. Hover a link to preview its target.
- **Highlights and notes.** Select text to highlight it in four colors and attach a note. Anchors are stored as text, not DOM positions, so they survive outside edits to the file.
- **Copy for your agent.** Copy a highlight as `path:line` + quoted text + your note, ready to paste into a coding agent. Batch copy with "edit / ask / context" presets.
- **Reading progress.** Documents are marked as in progress when opened and done when you reach the end.
- **Find in page.** <kbd>⌘F</kbd> with case, whole-word and regex options.
- **Export to PDF.** <kbd>⌘P</kbd> exports the current document with highlights, diagrams and page numbers.
- **Open in editor.** <kbd>⌘E</kbd> opens the current document in VS Code, Cursor, Zed, Sublime Text or any command you configure.

### Search

- **<kbd>⌘K</kbd> full-text search.** Parallel in-memory scan with substring matching, so two-character CJK words match directly. Scoped to the current space by default; title, body and filename fields can be toggled.
- **Search your highlights and agent memory** from the same palette.

### Agent memory

Switch the document list to "Memory" to read what AI agents have written about a project: Claude Code memory under `~/.claude/projects/…/memory/`, plus instruction files in the repository (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursor/rules`). Listing and reading only. Edits belong in your editor or with the agent.

### Privacy and safety

- The webview can only reach files through `project id + relative path`. `..` and symlinks pointing outside a mounted folder are rejected in Rust, and the Tauri `fs` plugin is not used.
- Links to scripts, programs and other files that could run code are never opened directly. Readout shows them in the file manager instead.
- No network access is needed to read your documents. Remote images embedded in a document are loaded by the webview as written.

## Install

Download the installer for your platform from [Releases](https://github.com/cinsondev/readout/releases).

| Platform | Package |
|----------|---------|
| macOS (Apple Silicon / Intel) | `.dmg` |
| Windows 10 / 11 | `.msi` or `-setup.exe` |
| Linux | `.deb`, `.rpm`, `.AppImage` |

- **macOS:** builds are not code-signed yet. On first launch macOS blocks the app. Go to System Settings → Privacy & Security and choose "Open Anyway", or run `xattr -dr com.apple.quarantine /Applications/Readout.app`.
- **Windows:** Readout uses the system WebView2 runtime, which ships with Windows 11 and most Windows 10 installations. On machines without it and without internet access, install Microsoft's [WebView2 Evergreen Standalone Installer](https://developer.microsoft.com/microsoft-edge/webview2/) first.

## Keyboard shortcuts

On Windows and Linux, <kbd>⌘</kbd> is <kbd>Ctrl</kbd> and <kbd>⌥</kbd> is <kbd>Alt</kbd>.

| Shortcut | Action |
|----------|--------|
| <kbd>⌘K</kbd> | Search documents, highlights, memory and project names |
| <kbd>⌘O</kbd> | Switch space / project |
| <kbd>⌘F</kbd> | Find in page |
| <kbd>⌘E</kbd> | Open in editor |
| <kbd>⌘P</kbd> | Export to PDF |
| <kbd>⌘B</kbd> / <kbd>⌥⌘B</kbd> | Toggle left sidebar / right panel |
| <kbd>⌘.</kbd> | Focus mode |
| <kbd>⇧⌘M</kbd> | Switch right panel between outline and highlights |
| <kbd>⌘1</kbd> – <kbd>⌘9</kbd>, <kbd>⌃Tab</kbd> | Switch tabs |
| <kbd>⌘W</kbd> | Close tab |
| <kbd>⌘=</kbd> / <kbd>⌘-</kbd> / <kbd>⌘0</kbd> | Zoom text |
| <kbd>⌘,</kbd> | Settings |

## Build from source

Requirements: [Rust](https://rustup.rs/) stable, [Node.js](https://nodejs.org/) 20.19+, [pnpm](https://pnpm.io/), and on Linux the [Tauri system dependencies](https://tauri.app/start/prerequisites/#linux).

```bash
pnpm install
pnpm tauri dev      # run with hot reload
pnpm tauri build    # build a release bundle
```

## Tech stack

Tauri 2 · Rust · React 19 · TypeScript · Vite · zustand · react-markdown · Shiki · Mermaid

Design decisions worth knowing before reading the code:

- **Rust owns the config.** Every write goes through one function that persists atomically and rolls back memory on failure. The frontend persists nothing.
- **Commands are a thin layer** over domain modules, so end-to-end tests cover the whole chain without starting a webview.
- **Search is a parallel in-memory scan**, not an index. At this corpus size (hundreds of files, a few MB) it is fast enough, and it avoids the tokenizer limits that break short CJK queries.

## Contributing

Issues and pull requests are welcome, in English or Chinese. Most existing code comments are in Chinese; new ones can be in either language. See [CONTRIBUTING.md](./CONTRIBUTING.md) for setup, conventions and the invariants to keep; [ARCHITECTURE.md](./docs/ARCHITECTURE.md) is the detailed architecture guide (in Chinese).

## License

[MIT](./LICENSE)
