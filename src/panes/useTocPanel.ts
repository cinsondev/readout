/**
 * 右侧「目录 | 标注」面板此刻是否出现，以及工具栏目录按钮 / ⌥⌘B 共用的开关。
 *
 * 面板不出现有三种来由，按「谁说了算」分开存：
 *   * **专注模式**（`focusMode`，store）：只留标签栏和正文，面板跟侧栏一起让位。
 *   * **用户明确收起**（`tocHidden`，store，落盘，全局）：「我不要这一栏」是对所有文档说的。
 *   * **自动收起**（这里算，按文档，不落盘）：停在「目录」段、标题不足 `AUTO_MIN_HEADINGS` 个、
 *     这篇也没有标注时，面板下面几百像素全是空白，不如把宽度还给正文；窗口窄于 `NARROW`
 *     时同理（原来是 CSS 媒体查询，挪进来是为了让按钮的按下态与面板是否可见一致）。
 *
 * 自动收起只是默认值，不是禁令：用户点「目录」按钮 / ⌥⌘B 就对这篇临时展开（store 的 `tocPeekKey`），
 * 换一篇复位 —— 短文要不要看目录是逐篇的判断，没必要为它写盘。
 * 按钮按下态 = 面板此刻可见，三种来由在按钮上不区分；点一下永远翻转可见性（`toggleToc`）。
 */
import { useLayoutEffect, useState, useSyncExternalStore } from "react";

import { marksMemo } from "../lib/marks";
import { tocVisible, useStore } from "../store";

export interface Heading {
  id: string;
  text: string;
  level: number;
}

/** 少于这么多个标题的文档默认不展开目录：两个标题的目录一眼就看完了，不值得占一栏 */
const AUTO_MIN_HEADINGS = 3;

/** 窗口窄到这个程度，目录先让位给正文 */
const NARROW = "(max-width: 1180px)";

/**
 * 从渲染后的正文 DOM 抓章节标题（id 由 rehype-slug 生成），而不是二次解析 markdown ——
 * 两边解析规则一旦不一致，点击就会跳错位置。
 *
 * 抓取放在面板外面：面板自动收起时 Toc 根本不挂载，标题数却正是决定它挂不挂的依据。
 * 用 layout effect：换文档后第一次绘制前就拿到新标题数，面板不会先按上一篇的结论闪一下。
 */
function useHeadings(container: HTMLElement | null, deps: unknown): Heading[] {
  const [items, setItems] = useState<Heading[]>([]);
  useLayoutEffect(() => {
    // 正文没渲染（读取失败）时清空，否则会挂着上一个标签的目录
    if (!container) {
      setItems([]);
      return;
    }
    // 常规文档 h1 是标题、h2 起才是章节；但 AI 生成的文档常有多个 h1 当章节用，
    // 这时不收 h1 目录就是空的
    const h1s = container.querySelectorAll("h1[id]").length;
    const sel = h1s >= 2 ? "h1[id], h2[id], h3[id], h4[id]" : "h2[id], h3[id], h4[id]";
    setItems(
      Array.from(container.querySelectorAll<HTMLElement>(sel), (h) => ({
        id: h.id,
        text: h.textContent ?? "",
        level: Number(h.tagName[1]),
      })),
    );
  }, [container, deps]);
  return items;
}

// MediaQueryList 只建一份：getSnapshot 每次渲染都会调，每次 matchMedia 都是新对象
let narrowMql: MediaQueryList | null = null;
const mql = () => (narrowMql ??= window.matchMedia(NARROW));
const subscribeNarrow = (cb: () => void) => {
  const m = mql();
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};
const isNarrow = () => mql().matches;

interface Args {
  container: HTMLElement | null;
  deps: unknown;
  projectId: string | null;
  rel: string | null;
}

export function useTocPanel({ container, deps, projectId, rel }: Args) {
  const segment = useStore((s) => s.sidePanel);
  const toggleToc = useStore((s) => s.toggleToc);
  const visible = useStore((s) => s.activeKey !== null && tocVisible(s));

  const headings = useHeadings(container, deps);
  // 只订阅「有没有标注」这个布尔值：标注增删改不该让整个正文组件跟着重渲染，
  // 只有 0 ↔ 1 这一下会改变自动收起的结论
  const hasMarks = useSyncExternalStore(
    marksMemo.subscribe,
    () => !!projectId && !!rel && marksMemo.get(projectId, rel).length > 0,
  );
  const narrow = useSyncExternalStore(subscribeNarrow, isNarrow);

  const auto = narrow || (segment === "toc" && headings.length < AUTO_MIN_HEADINGS && !hasMarks);
  // 自动收起的结论上报给 store：⌥⌘B、工具栏按钮都走 store 的 toggleToc，
  // 判断要在同一处。layout effect：赶在绘制前，面板不会先按上一篇的结论闪一下
  useLayoutEffect(() => {
    if (useStore.getState().tocAuto !== auto) useStore.setState({ tocAuto: auto });
  }, [auto]);

  return { visible, toggle: toggleToc, headings };
}
