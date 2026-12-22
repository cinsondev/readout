/**
 * 高亮的内存索引 + Range 重建。
 *
 * 内存即时更新；落盘由调用方逐条调 api.markAdd/Update/Remove，本模块不负责去抖。
 *
 * 锚点是「文本」，行号只是提示。重建时先去 `data-line=line` 的那个顶层块里按文本找，
 * 找不到（上方插了几行、行号漂了）就退到整篇正文里找，取离原行号最近的那处。
 * 同一段里同样的文字出现两次时，用建高亮时记下的块内偏移 `offset` 选最近的一处。
 *
 * 比较前把两边的空白都折叠成单个空格：选区文本（`Selection.toString()`）是渲染后的，
 * 源文件里的软换行在那里是一个空格，而 DOM 文本节点里仍是 `\n`，不归一化就永远对不上。
 *
 * Range 允许跨文本节点：一半在 `<strong>` 里、或者代码块里被 shiki 切成一个个 token 的
 * 选区，都要完整画出来，而不是只画第一个节点。
 */
import { tr } from "../i18n";
import { useSyncExternalStore } from "react";

import type { Mark } from "../types";
import { revealFolded } from "./fold";

/**
 * 内存索引与订阅者挂在 import.meta.hot.data 上：开发时本模块热更新会重新执行，
 * 不这么做 mem 就被换成空的，seed 又不会再跑，标注列表直到重启前都是空的。生产构建没有 hot。
 */
const hot = import.meta.hot?.data as { mem?: Map<string, Mark[]>; listeners?: Set<() => void> } | undefined;
const mem: Map<string, Mark[]> = hot?.mem ?? new Map();
/** 增删改后通知订阅者（标注面板、栏 2 的计数）。内存索引不在 store 里，得自己发信号 */
const listeners: Set<() => void> = hot?.listeners ?? new Set();
if (hot) {
  hot.mem = mem;
  hot.listeners = listeners;
}
/** 没有记录时返回同一个空数组：useSyncExternalStore 比较引用，每次新建会被判成一直在变 */
const EMPTY: Mark[] = [];
const emit = () => listeners.forEach((fn) => fn());

const key = (pid: string, rel: string) => `${pid}:${rel}`;

export const marksMemo = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },

  /** 启动时用配置里的存量填充。 */
  seed(byDoc: Record<string, [string, Mark[]][]> | undefined) {
    if (!byDoc) return;
    for (const [pid, list] of Object.entries(byDoc)) {
      for (const [rel, marks] of list) mem.set(key(pid, rel), marks);
    }
  },

  get(pid: string, rel: string): Mark[] {
    return mem.get(key(pid, rel)) ?? EMPTY;
  },

  add(pid: string, rel: string, mark: Mark) {
    const k = key(pid, rel);
    const cur = mem.get(k) ?? [];
    const next = cur.filter((m) => m.id !== mark.id);
    next.push(mark);
    mem.set(k, next);
    emit();
  },

  update(pid: string, rel: string, id: string, color: string, note: string | null) {
    const k = key(pid, rel);
    const cur = mem.get(k);
    if (!cur) return;
    // 空批注与无批注是一回事，与 Rust 侧的归一化保持一致
    const n = note && note.trim() ? note : null;
    const next = cur.map((m) => (m.id === id ? { ...m, color, note: n } : m));
    mem.set(k, next);
    emit();
  },

  remove(pid: string, rel: string, id: string) {
    const k = key(pid, rel);
    const cur = mem.get(k);
    if (!cur) return;
    const next = cur.filter((m) => m.id !== id);
    mem.set(k, next);
    emit();
  },
};

/** 订阅某篇文档的高亮列表，增删改时重渲染。 */
export function useDocMarks(pid: string | null, rel: string | null): Mark[] {
  return useSyncExternalStore(marksMemo.subscribe, () =>
    pid && rel ? marksMemo.get(pid, rel) : EMPTY,
  );
}

/** 按文档顺序排：先行号，再块内偏移。列表要与阅读顺序一致，才能和正文对上。 */
export function sortByPosition(marks: Mark[]): Mark[] {
  return [...marks].sort((a, b) => a.line - b.line || (a.offset ?? 0) - (b.offset ?? 0));
}

/** 可选的高亮色。与 Rust `marks::COLORS` 一致，CSS 按 `readout-marks-<color>` 注册。 */
export const MARK_COLORS = ["amber", "green", "blue", "pink"] as const;
export const DEFAULT_COLOR = "amber";
export const MARK_COLOR_NAMES: Record<string, string> = {
  amber: tr("Yellow"),
  green: tr("Green"),
  blue: tr("Blue"),
  pink: tr("Pink"),
};
/** 色名 → tokens.css 里的系统色变量。amber 用的是 yellow，其余同名。 */
export const markColorVar = (c: string) => (c === "amber" ? "--sc-yellow" : `--sc-${c}`);

// ———————————————————————— 文本流 ————————————————————————

interface Stream {
  text: string;
  nodes: { node: Text; start: number }[];
}

/** 把元素下的文本节点拼成一段文本，记住每个节点的起始偏移。跳过的隐藏文本与 find.ts 基本一致（那边还多跳一个 .cb-fold）。 */
function stream(el: HTMLElement): Stream {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      const p = n.parentElement;
      if (!p) return NodeFilter.FILTER_REJECT;
      if (p.closest("script, style, .cb-bar, .mermaid-box")) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes: Stream["nodes"] = [];
  let text = "";
  let n = walker.nextNode() as Text | null;
  while (n) {
    nodes.push({ node: n, start: text.length });
    text += n.data;
    n = walker.nextNode() as Text | null;
  }
  return { text, nodes };
}

const isSpace = (c: string) => /\s/.test(c);

/** 空白折叠成单个空格。`map[i]` 是归一化后第 i 个字符在原文里的位置，末尾多一个哨兵。 */
function normalize(raw: string): { norm: string; map: number[] } {
  let norm = "";
  const map: number[] = [];
  let lastSpace = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (isSpace(c)) {
      if (lastSpace) continue;
      lastSpace = true;
      norm += " ";
      map.push(i);
    } else {
      lastSpace = false;
      norm += c;
      map.push(i);
    }
  }
  map.push(raw.length);
  return { norm, map };
}

/** 归一化后的 needle 在流里的所有出现位置，以原文偏移 [start, end) 返回。 */
function occurrences(st: Stream, needle: string): { start: number; end: number }[] {
  const nn = normalize(needle).norm.trim();
  if (!nn) return [];
  const { norm, map } = normalize(st.text);
  const out: { start: number; end: number }[] = [];
  let from = 0;
  for (;;) {
    const i = norm.indexOf(nn, from);
    if (i < 0) break;
    out.push({ start: map[i], end: map[i + nn.length - 1] + 1 });
    from = i + 1;
  }
  return out;
}

/** 流里的原文偏移区间 → 可跨文本节点的 Range。 */
function rangeOf(st: Stream, start: number, end: number): Range | null {
  let s: Stream["nodes"][number] | null = null;
  let e: Stream["nodes"][number] | null = null;
  for (const n of st.nodes) {
    if (n.start <= start) s = n;
    if (n.start < end) e = n;
  }
  if (!s || !e) return null;
  const r = document.createRange();
  r.setStart(s.node, Math.min(start - s.start, s.node.data.length));
  r.setEnd(e.node, Math.min(end - e.start, e.node.data.length));
  return r;
}

/** node 所在的顶层块（root 的直接子元素）。 */
function blockOf(root: HTMLElement, node: Node): HTMLElement | null {
  let n: Node | null = node;
  while (n && n.parentNode !== root) n = n.parentNode;
  return n && n.nodeType === 1 ? (n as HTMLElement) : null;
}

/** 块的源文件行号。 */
function lineOf(block: HTMLElement): number {
  return Number(block.dataset.line ?? 0);
}

/**
 * 行号对应的顶层块。rehype 给行内元素也打了 data-line，所以先命中的可能是段落中间的
 * `<strong>`，再往上爬到顶层块，否则选区稍微超出那个行内元素就找不到了。
 */
function blockForLine(root: HTMLElement, line: number): HTMLElement | null {
  const el = root.querySelector<HTMLElement>(`[data-line="${line}"]`);
  return el ? blockOf(root, el) : null;
}

export interface Found {
  range: Range;
  mark: Mark;
}

/** 在 root 内为每条 mark 重建 Range。失效的（整篇都找不到原文）进 stale，数据保留不画。 */
export function buildRanges(root: HTMLElement, marks: Mark[]): { found: Found[]; stale: Mark[] } {
  const found: Found[] = [];
  const stale: Mark[] = [];
  const streams = new Map<HTMLElement, Stream>();
  const streamFor = (el: HTMLElement) => {
    let st = streams.get(el);
    if (!st) {
      st = stream(el);
      streams.set(el, st);
    }
    return st;
  };
  let rootStream: Stream | null = null;

  for (const m of marks) {
    let hit: Range | null = null;
    const block = blockForLine(root, m.line);
    if (block) {
      const st = streamFor(block);
      const occ = occurrences(st, m.text);
      if (occ.length) {
        const want = m.offset ?? 0;
        const best = occ.reduce((a, b) => (Math.abs(b.start - want) < Math.abs(a.start - want) ? b : a));
        hit = rangeOf(st, best.start, best.end);
      }
    }
    if (!hit) {
      // 行号漂了：整篇找，取离原行号最近的那处
      rootStream ??= stream(root);
      const st = rootStream;
      const occ = occurrences(st, m.text);
      let bestDist = Infinity;
      for (const o of occ) {
        const r = rangeOf(st, o.start, o.end);
        if (!r) continue;
        const b = blockOf(root, r.startContainer);
        const dist = b ? Math.abs(lineOf(b) - m.line) : Infinity;
        if (dist < bestDist) {
          bestDist = dist;
          hit = r;
        }
      }
    }
    if (hit) found.push({ range: hit, mark: m });
    else stale.push(m);
  }
  return { found, stale };
}

/** 一条高亮此刻画在屏幕上的矩形（多行时取每行各一块）。失效的返回空数组。 */
export function rectsOf(root: HTMLElement, mark: Mark): DOMRect[] {
  const { found } = buildRanges(root, [mark]);
  return found.length ? Array.from(found[0].range.getClientRects()) : [];
}

// ———————————————————————— 选区 ————————————————————————

export interface Anchor {
  line: number;
  text: string;
  offset: number;
  /** 选区所在的顶层块 */
  block: HTMLElement;
}

/**
 * 当前选区能不能做成一条高亮：非空、整个落在 root 里、而且不跨顶层块。
 * 跨块（一段半）的选区返回 "cross"：块内按文本找永远找不到，存了也只是一条看不见的记录。
 */
export function selectionAnchor(root: HTMLElement): Anchor | "cross" | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const text = sel.toString();
  if (!text.trim()) return null;
  let a = blockOf(root, range.startContainer);
  let b = blockOf(root, range.endContainer);
  // 三击段落时 WebKit 把选区扩展到下一块开头(offset 0)，实际文本不含下一块。
  // end 蹭在 b 最开头 → 归并到 a；start 蹭在 a 最末尾 → 归并到 b。
  if (a && b && a !== b) {
    if (range.endOffset === 0) b = a;
    else if (range.startOffset === nodeLen(range.startContainer)) a = b;
  }
  if (!a || !b) return null;
  if (a !== b) return "cross";
  // 块首到选区起点的原文长度，就是选区在块文本流里的偏移
  const pre = document.createRange();
  pre.selectNodeContents(a);
  pre.setEnd(range.startContainer, range.startOffset);
  return { line: lineOf(a), text, offset: pre.toString().length, block: a };
}

/** 节点的文本长度：文本节点取 data.length，元素取 textContent 长度。 */
function nodeLen(n: Node): number {
  return n.nodeType === 3 ? (n as Text).data.length : (n.textContent?.length ?? 0);
}

/** 当前选区是否与已有高亮相交。相交就不该再叠一层，否则同一处会堆出好几条。 */
export function selectionOverlaps(root: HTMLElement, marks: Mark[]): boolean {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !marks.length) return false;
  const r = sel.getRangeAt(0);
  for (const { range } of buildRanges(root, marks).found) {
    const startsBeforeEnd = r.compareBoundaryPoints(Range.START_TO_END, range) > 0;
    const endsAfterStart = r.compareBoundaryPoints(Range.END_TO_START, range) < 0;
    if (startsBeforeEnd && endsAfterStart) return true;
  }
  return false;
}

// ———————————————————————— 画 ————————————————————————

const NAME = "readout-marks";
const NAME_NOTE = "readout-marks-note";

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

/**
 * 画出全部高亮。按颜色各注册一个 Highlight，带批注的再叠一层下划线标记 ——
 * 不然用户看不出哪条高亮背后藏着批注，只能挨个点开。返回失效的那几条。
 */
export function paintMarks(root: HTMLElement, marks: Mark[]): Mark[] {
  const reg = registry();
  if (!reg) return [];
  const { found, stale } = buildRanges(root, marks);
  lastPainted = { root, found };
  // 没有 Range 时也放一个空的 Highlight 而不是删掉注册项：WebKit 对 delete 的重绘更懒
  for (const color of MARK_COLORS) {
    const ranges = found.filter((p) => (p.mark.color || DEFAULT_COLOR) === color).map((p) => p.range);
    reg.highlights.set(`${NAME}-${color}`, new reg.Highlight(...ranges));
  }
  const noted = found.filter((p) => p.mark.note).map((p) => p.range);
  reg.highlights.set(NAME_NOTE, new reg.Highlight(...noted));
  forceRepaint(root);
  return stale;
}

/**
 * WKWebView 改了 Highlight 注册表后不一定立刻重绘，删掉的高亮会一直留到下一次选区变化。
 * 碰一下正文的 opacity 逼它重绘一帧：0.999 与 1 肉眼看不出差别，下一帧就还原。
 */
function forceRepaint(root: HTMLElement) {
  root.style.opacity = "0.999";
  requestAnimationFrame(() => {
    root.style.opacity = "";
  });
}

export function clearMarks() {
  lastPainted = null;
  const reg = registry();
  if (!reg) return;
  for (const color of MARK_COLORS) reg.highlights.delete(`${NAME}-${color}`);
  reg.highlights.delete(NAME_NOTE);
}

// ———————————————————————— 命中 ————————————————————————

/** 上一次 paintMarks 的结果。hover / click 的命中判定复用它，不必每次鼠标移动都重建 Range。 */
let lastPainted: { root: HTMLElement; found: Found[] } | null = null;

/** 屏幕坐标 (x, y) 落在哪条高亮上。按每行的矩形判定，而不是多行的并集框，否则行间空白也算命中。 */
export function markAt(root: HTMLElement, marks: Mark[], x: number, y: number): Mark | null {
  const found =
    lastPainted && lastPainted.root === root ? lastPainted.found : buildRanges(root, marks).found;
  for (const { range, mark } of found) {
    for (const r of Array.from(range.getClientRects())) {
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return mark;
    }
  }
  return null;
}

const NAME_FLASH = "readout-marks-flash";
let flashTimer = 0;

/** 把某条高亮滚进视口中部并闪一下。找不到原文（stale）时什么都不做并返回 false。 */
export function revealMark(root: HTMLElement, scroller: HTMLElement, mark: Mark): boolean {
  const { found } = buildRanges(root, [mark]);
  const range = found[0]?.range;
  if (!range) return false;
  // 高亮可能落在折叠的长代码块里，先展开再量位置，否则滚过去什么都看不见
  revealFolded(range.startContainer);
  const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
  const box = scroller.getBoundingClientRect();
  const top = scroller.scrollTop + rect.top - box.top - box.height / 3;
  scroller.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  const reg = registry();
  if (reg) {
    reg.highlights.set(NAME_FLASH, new reg.Highlight(range));
    forceRepaint(root);
    window.clearTimeout(flashTimer);
    flashTimer = window.setTimeout(() => {
      reg.highlights.delete(NAME_FLASH);
      forceRepaint(root);
    }, 1400);
  }
  return true;
}
