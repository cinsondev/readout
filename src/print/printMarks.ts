/**
 * 打印时的高亮：把每条高亮包成真的 `<mark>` 元素。
 *
 * 正文里高亮走 CSS Custom Highlight API，不碰 DOM（DOM 归 React 管）。打印窗口不一样：
 * 它渲染一次、印完就关，不会再有 React 更新；而 `::highlight` 在三家引擎的打印路径里画不画、
 * 背景色带不带得进 PDF 并无保证。换成真元素加 print-color-adjust，哪家都一样。
 *
 * 一条一条地包，每包完一条再为下一条重建 Range：包裹会拆文本节点，
 * 一次建好全部 Range 再逐个包，后面的 Range 可能落在已经被拆走的节点上。
 * 定位规则与正文完全相同（`buildRanges`），正文里画得出的，纸上也画得出。
 */
import { buildRanges, DEFAULT_COLOR, MARK_COLORS } from "../lib/marks";
import type { Mark } from "../types";

export function wrapMarks(root: HTMLElement, marks: Mark[]) {
  for (const m of marks) {
    const range = buildRanges(root, [m]).found[0]?.range;
    if (!range) continue; // 原文已改、找不到的，正文里也是不画的
    const color = (MARK_COLORS as readonly string[]).includes(m.color) ? m.color : DEFAULT_COLOR;
    wrapRange(range, color);
  }
}

function wrapRange(range: Range, color: string) {
  // 先把边界记下来：一动 DOM，Range 自己的边界就会跟着变
  const { startContainer, startOffset, endContainer, endOffset } = range;
  const texts: Text[] = [];
  const top = range.commonAncestorContainer;
  if (top.nodeType === Node.TEXT_NODE) {
    texts.push(top as Text);
  } else {
    const walker = document.createTreeWalker(top, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (range.intersectsNode(n)) texts.push(n as Text);
    }
  }
  for (const t of texts) {
    const from = t === startContainer ? startOffset : 0;
    const to = t === endContainer ? endOffset : t.length;
    if (to <= from) continue;
    // 表格行、列表项之间的换行也是文本节点，把它们包进 <mark> 会造出不合法的结构
    if (!t.data.slice(from, to).trim()) continue;
    let piece = t;
    if (from > 0) piece = piece.splitText(from);
    if (to - from < piece.length) piece.splitText(to - from);
    const mark = document.createElement("mark");
    mark.className = `pv-mark pv-mark-${color}`;
    piece.parentNode?.insertBefore(mark, piece);
    mark.appendChild(piece);
  }
}
