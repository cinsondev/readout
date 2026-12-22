/**
 * Shiki 单例。
 *
 * 两个设计点：
 *   1) `createHighlighter` 异步、`codeToHtml` 同步 —— 正合 react-markdown 的同步渲染模型：
 *      启动时初始化一次，之后每个代码块同步高亮。
 *   2) **只预载核心语言，其余按需**。一次性载入几十种语法会把 shiki 的全部
 *      语法包（含 markdown 这种嵌套了几十种语言的巨无霸）都拉进启动路径。
 *      代码块遇到未载入的语言时自己去 `loadLanguage`，载完重渲染那一块。
 */
import { useEffect, useState } from "react";
import type { Highlighter } from "shiki";

/** 预载：技术文档里出现频率最高的十种。其余走按需加载。 */
const CORE_LANGS = [
  "bash", "json", "typescript", "javascript", "tsx", "python", "yaml", "rust", "sql", "diff",
];

/** github 双主题：靠 CSS 变量切换，切主题不用重新高亮。 */
export const SHIKI_THEMES = { light: "github-light", dark: "github-dark" } as const;

/** 常见别名 → shiki 语言 id。 */
const ALIAS: Record<string, string> = {
  js: "javascript", ts: "typescript", jsx: "tsx", py: "python", rb: "ruby",
  sh: "bash", shell: "bash", zsh: "bash", console: "bash", yml: "yaml",
  dockerfile: "docker", "c++": "cpp", "c#": "csharp", cs: "csharp",
  golang: "go", md: "markdown", htm: "html", plaintext: "text", txt: "text",
  vim: "viml", conf: "ini", proto: "protobuf",
};

let instance: Highlighter | null = null;
let pending: Promise<Highlighter> | null = null;
/** shiki 内置语言 id 集合，用来判断某个语言值不值得去 loadLanguage。 */
let known: Set<string> = new Set();
/** 正在按需加载的语言数。打印窗口要等它归零再出 PDF，否则那几块代码是没上色的纯文本 */
let loadingLangs = 0;

/** 高亮器是否还有活没干完：没初始化好，或有语言正在加载。 */
export function highlighterBusy(): boolean {
  return !instance || loadingLangs > 0;
}

export function initHighlighter(): Promise<Highlighter> {
  if (instance) return Promise.resolve(instance);
  if (!pending) {
    pending = import("shiki").then(async (m) => {
      // bundledLanguages 只是「语言 id → 动态 import 函数」的表，本身不含语法数据
      known = new Set(Object.keys(m.bundledLanguages));
      const h = await m.createHighlighter({
        themes: Object.values(SHIKI_THEMES),
        langs: CORE_LANGS,
      });
      instance = h;
      return h;
    });
  }
  return pending;
}

export function useHighlighter(): Highlighter | null {
  const [hl, setHl] = useState<Highlighter | null>(instance);
  useEffect(() => {
    if (hl) return;
    let alive = true;
    initHighlighter()
      .then((h) => alive && setHl(h))
      .catch((e) => console.error("[readout] failed to initialize shiki", e));
    return () => {
      alive = false;
    };
  }, [hl]);
  return hl;
}

/** 代码块上写的语言名 → shiki 语言 id；没写按纯文本。 */
function resolveAlias(lang: string | undefined): string {
  if (!lang) return "text";
  const l = lang.toLowerCase();
  return ALIAS[l] ?? l;
}

/**
 * 确保某语言可用。返回实际该用的语言 id：
 * 已载入 → 该语言；未载入但内置 → 先返回 "text"，后台加载完调 onReady 触发重渲染；
 * 完全不认识 → "text"。
 */
export function ensureLang(
  hl: Highlighter,
  lang: string | undefined,
  onReady: () => void,
): string {
  const l = resolveAlias(lang);
  if (l === "text" || hl.getLoadedLanguages().includes(l)) return l;
  if (!known.has(l)) return "text";

  loadingLangs++;
  void hl
    .loadLanguage(l as Parameters<Highlighter["loadLanguage"]>[0])
    .then(onReady)
    .catch(() => {
      /* 加载失败就一直用纯文本，不必打扰用户 */
    })
    .finally(() => loadingLangs--);
  return "text";
}
