# Readout: guide for coding agents

Readout is a Tauri 2 desktop app that reads Markdown from many local project folders. Rust backend in `src-tauri/`, React 19 + TypeScript frontend in `src/`.

This file holds what you need on every task. Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (in Chinese) for the section on the module you are changing; it records why things are the way they are and what was already tried and removed. [docs/QUALITY.md](docs/QUALITY.md) explains each check and what to do when it fails.

## Commands

```bash
pnpm install
pnpm tauri dev                                # the app, with hot reload
pnpm verify                                   # every check; run before you say you are done
pnpm verify --fast                            # types, lint, unit and contract tests, rustfmt
pnpm verify --only lint,test                  # selected steps
pnpm exec vitest run src/lib/find.test.ts     # one test file
pnpm exec playwright install webkit chromium  # once, before the UI tests
pnpm e2e -g "finds text"                      # one UI test; needs `pnpm build` first
cargo test --lib scan::                       # one Rust module, in src-tauri/
```

Port 1420 belongs to the developer's running app. Don't stop that process. The UI tests use port 4319.

## What to run when

| You changed | Run |
| --- | --- |
| A type, a public function or a name used in several files | `pnpm typecheck`, right away |
| Logic in `src/lib` or `src/markdown` | its test file, plus a new case for the change |
| A component, a style or a shortcut | `pnpm build`, then `pnpm e2e` |
| A command, a model shared with Rust, a dependency, a version | `pnpm test` (contracts) |
| Rust | `cargo test --lib <module>::` |
| Anything, before you finish | `pnpm verify` |

- Read the last line of `pnpm verify`. `skipped` and `not selected` steps did not run, so don't report them as passing.
- Don't pipe a check into `tail` or `head`. The pipe hides the exit code.
- When a check fails, fix the cause. Don't loosen a rule, delete an assertion, raise a limit or skip a test to make it pass. If the rule itself is wrong, change it and say why in the pull request.
- The UI tests use a fake backend. They don't cover the native menu, the PDF writer, file associations or real webview differences. If you touched those, say that they need a manual check, and on which platform.

## Rules

Breaking one of these causes damage that is hard to see in review. The last column says what catches it.

| Rule | If you break it | Caught by |
| --- | --- | --- |
| Commands take `(project_id, rel)` and resolve it with `scan::resolve_in_root` | A document can read any file on the disk | Rust tests, contract on argument names |
| `open_project_file` opens only the types in `launch.rs` | Clicking a link in a cloned repository runs a program | contract |
| Don't widen the CSP, the capabilities or the plugin list | A document can call commands | contract |
| Raw HTML only through the sanitizer in `Renderer.tsx` | Script injection | lint, UI test |
| Write configuration only through `AppState::update()` | Memory and disk disagree after a crash | review |
| The frontend persists nothing | Two sources of truth drift apart | lint |
| Commands that touch files use `#[tauri::command(async)]` | The window freezes | contract |
| A command changes in four places: `commands.rs`, `lib.rs`, `src/types.ts`, `src/api/index.ts` | It fails when the user clicks | contract |
| `useStore((s) => s.field)`, never without a selector, never returning a new array or object | Slow rendering, or an endless loop | lint |
| UI text goes through `tr()` or `l10n!` | It stays untranslated | lint, types, UI test |
| Colors come from `src/styles/tokens.css` | It breaks in the dark theme | contract, lint |
| Startup reads only the configuration, never a project folder | Startup takes seconds with many projects | review |
| No file watcher | It was removed: startup took tens of seconds | review |

## Conventions

- Comments say why, not what: the trade-off, the alternative that was ruled out, what breaks if it changes. English or Chinese.
- Put logic in a domain module, not in a `#[tauri::command]` function, so `src-tauri/src/e2e.rs` can test it without a window.
- A bug fix starts with a test that fails.
- When you find another "change this and you must change that", add a contract test in `tests/contracts/` instead of a comment.
- When you change how something works, update its section in `docs/ARCHITECTURE.md`.
- Don't commit or push unless you were asked to.
