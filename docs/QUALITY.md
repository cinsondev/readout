# Quality checks

What each check protects, when it runs, and what to do when it fails. The scripts and configuration files are the source of truth. If this page disagrees with them, fix this page.

## Overview

`pnpm verify` runs everything. Git hooks and CI call the same script with a subset of the steps, so a check can't exist only in CI.

| Step | What it catches | Hook | CI |
| --- | --- | --- | --- |
| `typecheck` | Type errors, unused code, missing translations | pre-push | yes |
| `lint` | Unhandled promises, wrong hook dependencies, and the project rules below | pre-commit (staged files), pre-push | yes |
| `test` | Logic, contracts between files, and lint rules that stopped working | pre-push | yes |
| `build` | Bundling errors | | yes |
| `bundle` | A large library loaded at startup | | yes |
| `e2e` | Broken screens, script injection, content blocked by the CSP, clipped or untranslated text | | yes |
| `fmt` | Rust formatting | pre-commit (staged files), pre-push | yes |
| `clippy` | Rust warnings, which count as errors | | Linux, macOS, Windows |
| `cargo-test` | Scanning, search, paths, configuration, export | | Linux, macOS, Windows |
| `deny` | Vulnerable dependencies, licenses that don't fit, unknown sources | | weekly, and when dependencies change |

Independent steps run in parallel, and you see every failure at once. `deny` is skipped when [cargo-deny](https://github.com/EmbarkStudios/cargo-deny) is not installed, and the last line says so.

A failing check is never fixed by loosening it. If the rule no longer holds, change the rule in the same pull request and explain why.

## Lint

`eslint.config.js` holds the project rules. Each message states the consequence and the fix.

`tests/lint/rules.test.ts` runs a failing example against the real configuration for every rule. A typo in a selector would otherwise turn a rule off without anyone noticing. **When you add a rule, add an example.** The test fails until you do.

To make an exception, write the reason on the same line:

```ts
// eslint-disable-next-line react-hooks/exhaustive-deps -- why this is right here
```

An exception that is no longer needed is reported as an error.

## Unit tests

They live next to the code as `*.test.ts`. Coverage must stay at 85% of lines and 75% of branches for the logic in `src/lib`, `src/markdown/*.ts` and `src/i18n/index.ts`. A new file there counts as 0% until it has tests.

Components and the store are not counted. The UI tests cover them, and a component test with a mocked store mostly tests the mock.

A useful case is an input that really happens or a bug that really happened. Test the behavior, not the implementation.

## Contracts

`tests/contracts/` compares facts that are written down twice in places that can't import each other.

| File | What must agree |
| --- | --- |
| `ipc.test.ts` | Commands, their arguments and their registration; model fields in Rust and TypeScript; which commands may run on the main thread; which may take a path |
| `constants.test.ts` | Default excluded folders, highlight colors, text sizes, languages, events, the image protocol, version numbers, Tauri crates and their npm packages |
| `security.test.ts` | The CSP, webview permissions, Tauri plugins, file types that open directly |
| `theme.test.ts` | Light and dark tokens, colors outside `tokens.css`, undefined variables, text contrast |
| `docs.test.ts` | Links, file paths and scripts named in the docs; sections of translated documents |

To write one:

1. Read the literal from each source file with a simple regular expression. Don't reuse the code under test, or one bug will be wrong on both sides.
2. Use `one()` or `many()` from `source.ts`. They fail when nothing matches, so renaming a constant can't make the test pass forever.
3. Say in a comment what the user would see if the two sides disagreed.

A failure in `security.test.ts` means the boundary moved. Update it only after someone has decided that it should.

## UI tests

`e2e/` runs the production build in WebKit (the engine on macOS and Linux) and Chromium (WebView2 on Windows), with the same CSP as the packaged app. That CSP is not active in `pnpm tauri dev`, so this is the only automated check that would notice something being blocked.

`e2e/backend.ts` replaces Rust with fixed data. A command it doesn't know fails the test. Import `test` from `e2e/test.ts`: it also fails on uncaught exceptions and console errors.

- Wait for something visible, never for a fixed time.
- There are no retries. A test that fails sometimes has a cause.
- After a failure, open the trace: `pnpm exec playwright show-trace e2e/.output/<test>/trace.zip`.

## Bundle size

`scripts/check-bundle.mjs` adds up the JavaScript loaded at startup. Mermaid and most Shiki languages load on demand; a static import would pull them in without breaking anything visible.

## What is not automated

Check these by hand before a release, on macOS, Windows and Linux:

- [ ] Install the package, start it, mount a folder, quit and start again
- [ ] Open a `.md` file from the file manager, with Readout closed and with Readout running
- [ ] Export a PDF with a diagram, code and an image
- [ ] Copy a diagram as an image and paste it into another app
- [ ] Switch the language. The menu changes too (macOS)
- [ ] Shortcuts, including ⌘W and ⇧⌘W on macOS
- [ ] Type Chinese with an input method in the search box and in a note
