<!-- English or Chinese, either is fine. 中英文都可以。 -->

## What

<!-- What does this change? Link the issue, e.g. Closes #123. -->

## Why

<!-- The motivation and trade-offs: why this approach, and what you ruled out. -->

## How it was verified

<!-- Tests you ran and what you tried by hand, on which platform. -->

## Checklist

- [ ] `pnpm verify` passes. No check was loosened or skipped to get there
- [ ] A bug fix comes with a test that fails without it
- [ ] User-facing text is localized (`tr(...)` / `l10n!(...)`)
- [ ] If files are accessed, paths go through `scan::resolve_in_root`
- [ ] Comments explain why, not what
