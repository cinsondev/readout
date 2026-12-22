# Contributing to Readout

**English** · [简体中文](./CONTRIBUTING.zh-CN.md)

Issues and pull requests are welcome, in English or Chinese. This guide covers the development setup, the conventions, and the rules that keep Readout safe and fast.

## Setup

You need:

- [Rust](https://rustup.rs/) stable with `rustfmt` and `clippy`
- [Node.js](https://nodejs.org/) 20.19+ (CI uses 22) and [pnpm](https://pnpm.io/)
- On Linux, the [Tauri system dependencies](https://tauri.app/start/prerequisites/#linux)

```bash
rustup component add rustfmt clippy
pnpm install
pnpm tauri dev
```

`pnpm tauri dev` starts Vite on port 1420 and the desktop window. `pnpm dev` starts Vite alone; every `invoke` fails in a normal browser, so it is only useful for CSS work.

## Checks

One command runs every check. CI runs the same script, with the Rust checks on Linux, macOS and Windows:

```bash
pnpm exec playwright install webkit chromium   # once, for the UI tests
pnpm verify
pnpm verify --fast                             # a few seconds; also runs before each push
```

`pnpm install` sets up Git hooks that lint staged files on commit and run the fast checks on push.

[docs/QUALITY.md](docs/QUALITY.md) explains what each check protects and how to add one. If a check fails, fix the cause instead of loosening the check. A bug fix needs a test that fails without it.

Working with a coding agent? Point it to [AGENTS.md](AGENTS.md). You are responsible for what it writes, so review it before you open a pull request.

## Conventions

- **Comments explain why, not what.** Record the trade-off: why this approach, which obvious alternative was rejected, what breaks if it changes. Most existing comments are in Chinese. New comments can be in English or Chinese.
- Every user-facing string goes through localization. See [Translations](#translations).
- Logs and `expect` messages are in English, so they can be pasted into issues.
- Commit messages can be in English or Chinese. State the motivation.

## Translations

English is the source language. Simplified Chinese ships with it.

**Frontend.** Write the English text in the code: `tr("Open in {0}", editor)`. Then add the same key with its translation to `src/i18n/zh-CN.ts`. A missing key is a type error, and `pnpm test` checks placeholders and unused keys.

- `{0}` is the first argument. `{0|item|items}` picks singular or plural.
- `Confirm##inline` adds context for translators. The part after `##` is never shown.

**Rust.** Write both languages in place. The compiler checks the placeholders:

```rust
bail!("File not found: {rel}" | "文件不存在：{rel}");
let title = l10n!("Export PDF" | "导出 PDF");
```

If you don't write Chinese, use your best guess or the English text, and say so in the pull request.

**Adding a language.** Copy `src/i18n/zh-CN.ts`, translate the values, and register the pack in `src/i18n/index.ts`. The language list also lives in `src-tauri/src/i18n.rs`, `src/types.ts` and `SettingsModal.tsx`. Rust messages support only two languages today, so open an issue first and we will extend that part together.

## Rules to keep

Pull requests that break these will need rework. The full reasoning is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (in Chinese).

### Documents are untrusted

A mounted folder may be a repository someone just cloned. A link such as `[x](../../../.ssh/id_rsa)` must not read a file outside it, and `[setup](./setup.command)` must not run anything.

- `scan::resolve_in_root(root, rel)` is the only way to resolve a path. It rejects absolute paths and `..`, canonicalizes, and then compares prefixes, which also stops symlinks that point outside.
- Commands that touch project files take `(project_id, rel)`, never an absolute path from the frontend.
- `open_project_file` opens only the file types listed in `launch.rs`. Everything else is shown in the file manager. Before adding a type, make sure no platform executes it.
- The Tauri `fs` plugin is not used. To read something new, add a command that goes through `resolve_in_root`.
- Inline HTML goes through the allowlist in `src/markdown/Renderer.tsx`, covered by `Renderer.test.tsx`.

### Rust owns the configuration

All writes go through `AppState::update()`, which saves atomically and rolls back memory on failure. The frontend persists nothing; it works on snapshots from `config_get()`.

### Commands are a thin layer

`commands.rs` validates arguments, calls a domain module and saves. Logic belongs in modules such as `project.rs`, `scan.rs` and `search.rs`, so `e2e.rs` can test it without a webview.

Commands that touch the file system or write the configuration use `#[tauri::command(async)]`. Without it they run on the main thread and freeze the window.

Adding a command means changing four places: `commands.rs`, `generate_handler!` in `lib.rs`, `src/types.ts` and `src/api/index.ts`. Only `src/api/index.ts` calls `invoke`. The contract tests fail if one is missing.

### No file watcher

Watching every project meant walking whole trees at startup, which took tens of seconds. Readout rescans when you switch projects or the window regains focus, and checks the open document every 3 seconds.

### Mounts never nest

A folder inside a mounted project can't be mounted again, and mounting a parent absorbs its children after asking. Nesting would scan and find the same files twice.

### Frontend state

- There is one zustand store. Always select a field: `useStore((s) => s.field)`. Never call `useStore()` without a selector.
- A selector must not return a new array or object. In zustand v5 that causes an infinite loop.
- Colors are defined only in `src/styles/tokens.css`. Components use `var()`.
- Mermaid fixes its theme at `initialize`, so switching themes must initialize and redraw. Shiki uses CSS variables and needs neither.

## Documentation

`README.md` is the English source, with `README.zh-CN.md` and `README.ja.md` as translations. When you change one, update the others if you can, or mention it in the pull request.

## Reporting issues

For bugs, include your operating system, the Readout version, steps to reproduce, and a minimal Markdown sample if rendering is involved. For features, describe the situation you are in. “I have 30 projects and want to group them by tag” helps more than “add tags”.

Report security problems privately, as described in [SECURITY.md](SECURITY.md).

## License

By contributing, you agree to license your work under the [MIT License](LICENSE).
