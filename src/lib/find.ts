/**
 * 页内查找的底层：在渲染后的 DOM 里找出所有匹配并高亮。
 *
 * 用 CSS Custom Highlight API 而不是把匹配处包进 <mark>：正文 DOM 归 React 管，
 * 手动拆文本节点会让 React 在下一次更新时找不到自己创建的节点而崩溃。
 * Highlight API 只画不改，DOM 原封不动。不支持的 webview 上退化成只滚不画。
 *
 * 匹配按文本节点逐个做，跨节点的词（一半在 <strong> 里）匹配不到，
 * 对文档查找来说可以接受。
 */

import { revealFolded } from "./fold";

const NAME_ALL = "readout-find";
const NAME_CURRENT = "readout-find-current";

type HighlightCtor = new (...ranges: Range[]) => unknown;
interface HighlightRegistry {
  set(name: string, h: unknown): void;
  delete(name: string): void;
}

function registry(): { Highlight: HighlightCtor; highlights: HighlightRegistry } | null {
  const w = window as unknown as { Highlight?: HighlightCtor };
  const c = CSS as unknown as { highlights?: HighlightRegistry };
  if (!w.Highlight || !c.highlights) return null;
  return { Highlight: w.Highlight, highlights: c.highlights };
}

/** 匹配模式。三者可独立开关，与主流编辑器的查找条一致。 */
export interface FindOptions {
  caseSensitive?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
}

/** ASCII 词字符。JS 的 \w 不含 CJK，全字匹配对中文不生效 —— 这与 VS Code 一致。 */
function isWord(c: string | undefined): boolean {
  return c !== undefined && c !== "" && /[A-Za-z0-9_]/.test(c);
}

/** 位置 p 处是否存在词边界（\w 与 \W 的交界，含串首/串尾）。 */
function atBoundary(text: string, p: number): boolean {
  const before = p > 0 ? text[p - 1] : undefined;
  const at = p < text.length ? text[p] : undefined;
  return isWord(before) !== isWord(at);
}

/**
 * 找出 root 内所有匹配，返回可直接滚动定位的 Range 列表。
 *
 * 三种模式可叠加：大小写敏感、全字匹配、正则。默认大小写不敏感的子串匹配。
 * 正则非法时返回空集（不抛错），与编辑器一致 —— 用户改一个字符可能就合法了。
 */
export function findRanges(
  root: HTMLElement,
  query: string,
  opts: FindOptions = {},
): Range[] {
  const { caseSensitive = false, wholeWord = false, regex = false } = opts;
  if (!query) return [];

  let re: RegExp | null = null;
  if (regex) {
    try {
      re = new RegExp(query, `g${caseSensitive ? "" : "i"}`);
    } catch {
      return []; // 非法正则：按无匹配处理，不打扰用户
    }
  }

  const needle = caseSensitive ? query : query.toLowerCase();
  const out: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      const p = n.parentElement;
      if (!p) return NodeFilter.FILTER_REJECT;
      // 隐藏的、脚本样式里的文本不算
      if (p.closest("script, style, .cb-bar, .cb-fold, .mermaid-box")) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.textContent ?? "";
    if (re) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        // 零宽匹配会原地不动，手动推进避免死循环
        if (m[0].length === 0) {
          re.lastIndex++;
          continue;
        }
        if (
          wholeWord &&
          (!atBoundary(text, m.index) || !atBoundary(text, m.index + m[0].length))
        )
          continue;
        const r = document.createRange();
        r.setStart(n, m.index);
        r.setEnd(n, m.index + m[0].length);
        out.push(r);
      }
    } else {
      // 大小写转换可能改变长度（ß 之类），长度不等就只按原文匹配，保证 offset 正确
      const lower = text.toLowerCase();
      const hay = caseSensitive ? text : lower.length === text.length ? lower : text;
      let i = hay.indexOf(needle);
      while (i >= 0) {
        const end = i + needle.length;
        if (wholeWord && (!atBoundary(text, i) || !atBoundary(text, end))) {
          i = hay.indexOf(needle, i + 1);
          continue;
        }
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, end);
        out.push(r);
        i = hay.indexOf(needle, end);
      }
    }
  }
  return out;
}

/** 画出全部匹配，并把第 cur 条标成当前。 */
export function paint(ranges: Range[], cur: number) {
  const reg = registry();
  if (!reg) return;
  reg.highlights.set(NAME_ALL, new reg.Highlight(...ranges));
  const c = ranges[cur];
  if (c) reg.highlights.set(NAME_CURRENT, new reg.Highlight(c));
  else reg.highlights.delete(NAME_CURRENT);
}

export function clear() {
  const reg = registry();
  if (!reg) return;
  reg.highlights.delete(NAME_ALL);
  reg.highlights.delete(NAME_CURRENT);
}

/**
 * 把一个 Range 滚到滚动容器的视野中部。
 * 命中若在折叠的长代码块里，先展开再量位置 —— 否则滚过去什么都看不见，
 * 而且折叠时文档较短，目标位置可能超出可滚范围被截短。
 */
export function scrollTo(scroller: HTMLElement, r: Range) {
  revealFolded(r.startContainer);
  const rect = r.getBoundingClientRect();
  const box = scroller.getBoundingClientRect();
  const target = scroller.scrollTop + (rect.top - box.top) - box.height * 0.38;
  scroller.scrollTo({ top: Math.max(0, target) });
}

/** 位置不早于 el（搜索跳转定位到的那个块）的第一个匹配的下标；el 为空或其后没有匹配则 0。 */
export function firstAtOrAfter(ranges: Range[], el: Element | null): number {
  if (!el || ranges.length === 0) return 0;
  const top = el.getBoundingClientRect().top;
  const i = ranges.findIndex((r) => r.getBoundingClientRect().top >= top - 1);
  return i < 0 ? 0 : i;
}
