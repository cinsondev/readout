# Security Policy

## Reporting a vulnerability

Please do not open a public issue for security problems.

Report them privately through GitHub: on the repository page, go to **Security → Report a vulnerability** ([direct link](https://github.com/cinsondev/readout/security/advisories/new)). Include the Readout version, your operating system, and steps or a sample Markdown file that reproduces the problem.

Only the latest release receives security fixes.

## What counts

Readout renders Markdown files from folders you mount, and those files may come from sources you do not fully trust (a cloned repository, for example). Reports in these areas are especially useful:

- A document that makes Readout read, open or reveal a file outside the mounted folders (path traversal, symlinks, crafted links or image paths).
- A document whose content runs script in the webview or calls application commands (sanitizer bypass in inline HTML, Mermaid, front matter or link handling).
- Anything that makes Readout write to project files or agent memory files. It is designed to be read-only there.

## 中文说明

安全问题请不要开公开 Issue，请通过仓库页面的 **Security → Report a vulnerability** 私下报告，并附上 Readout 版本、操作系统和复现步骤（最好带一份能复现的 Markdown）。只有最新版本会收到安全修复。
