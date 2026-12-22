# Changelog

Notable changes to Readout. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.0.1] - 2026-12-22

### Security

- Upgraded Tauri from 2.11.5 to 2.12.7, which fixes [CVE-2026-155318](https://github.com/tauri-apps/tauri/security/advisories/GHSA-w28w-mhc8-qvjv): one app window could read data meant for another. Readout doesn't run scripts from documents, so the practical risk was low, but everyone on 1.0.0 should update.

## [1.0.0] - 2026-12-22

First public version.

### Added

- Mount project folders into spaces and read their Markdown in one window, with tabs, full-text search, highlights and notes, reading progress, PDF export and a read-only view of agent memory.
- English and Simplified Chinese interface that follows the system language.
- “Open with” support on Windows and Linux. A second launch hands its files to the window that is already open.

### Security

- Links to scripts, programs and other files that could run code are shown in the file manager instead of being opened.

[Unreleased]: https://github.com/cinsondev/readout/compare/v1.0.1...HEAD
[1.0.1]: https://github.com/cinsondev/readout/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/cinsondev/readout/releases/tag/v1.0.0
