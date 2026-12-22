/**
 * 快捷键与平台用语。界面里的快捷键提示一律按 macOS 的写法（⌘K、⌥⌘B）写在源码里，
 * 显示前过一遍 `kbd()`：Windows / Linux 上换成 Ctrl+K、Ctrl+Alt+B。
 *
 * 平台用 userAgent 同步判断，而不是读 `<html data-platform>`：后者要等 Rust 的
 * `platform()` 命令回来才写上，启动后第一轮渲染的提示文字会定格成 Mac 写法、不再更新。
 * 这里只关心「是不是 Mac」，userAgent 足够（WKWebView 带 Macintosh，WebView2 带 Windows）。
 */

import { tr } from "../i18n";

const UA = typeof navigator === "undefined" ? "" : navigator.userAgent;

const IS_MAC = /Mac/i.test(UA);
const IS_WIN = /Windows/i.test(UA);

/** 修饰键在非 Mac 上的名字。顺序按 Windows 惯例 Ctrl → Alt → Shift 重排 */
const MODS: [string, string][] = [
  ["⌃", "Ctrl"],
  ["⌘", "Ctrl"],
  ["⌥", "Alt"],
  ["⇧", "Shift"],
];

/**
 * 把 Mac 写法的快捷键换成当前平台的写法。只认紧挨着的一串修饰键 + 一个键，
 * 文中其余文字原样保留，所以可以直接包整句提示：`kbd("页内查找（⌘F）")`。
 * ⌃Tab 这种本来就是 Ctrl 的，在 Mac 上保持 ⌃。
 */
export function kbd(text: string): string {
  if (IS_MAC) return text;
  // 多字符的键名要排在单个字母前面：否则 ⌃Tab 只吞到 T，靠剩下的「ab」碰巧拼对
  return text.replace(/[⌃⌘⌥⇧]+(?:Tab|Enter|[A-Za-z0-9]|[↑↓←→↵,.=\-[\]])?/g, (seq) => {
    let rest = seq;
    const mods = new Set<string>();
    while (rest && "⌃⌘⌥⇧".includes(rest[0])) {
      mods.add(rest[0]);
      rest = rest.slice(1);
    }
    const names = MODS.filter(([m]) => mods.has(m)).map(([, n]) => n);
    // ⌘ 与 ⌃ 在非 Mac 上都是 Ctrl，同时出现时只写一次
    const parts = [...new Set(names)];
    if (rest === "↵") rest = "Enter";
    if (rest) parts.push(rest.length === 1 ? rest.toUpperCase() : rest);
    return parts.join("+");
  });
}

/** 系统文件管理器的名字：「在 X 中显示」 */
export const FILE_MANAGER = IS_MAC ? tr("Finder") : IS_WIN ? tr("File Explorer") : tr("the file manager");
