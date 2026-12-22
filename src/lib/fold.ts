/**
 * 长代码块折叠的对外约定：阈值，以及「把藏在折叠区里的东西亮出来」。
 *
 * 折叠是 CodeBlock 自己的 UI 状态，不进 store —— 它只关乎这一块、不落盘。
 * 但查找 / 搜索跳转 / 标注定位都会把视口滚向某个 DOM 节点，若节点在折叠区里，
 * 用户会看到滚过去却什么都没有。于是由这里按 DOM 位置找到那一块并展开：
 * 先同步去掉 data-folded（调用方紧接着就要量位置，等 React 重渲染就晚了），
 * 再发自定义事件让 CodeBlock 把自己的状态对齐，避免两边不一致。
 */

/** 超过这么多行才折叠：二三十行的块一屏能看完，折起来反而多点一下。 */
export const FOLD_MIN_LINES = 30;
/** 折叠时露出的行数：足够看清这块代码是干什么的，又不至于把正文切断。 */
export const FOLD_PREVIEW_LINES = 20;

/** CodeBlock 根节点上听的事件名。 */
export const UNFOLD_EVENT = "readout:cb-unfold";

const FOLDED = ".cb[data-folded]";

/**
 * 若 node 落在折叠的代码块里就展开它，返回是否展开了。
 *
 * node 也可以是 Renderer 包在代码块外面的 `[data-line]` 块（行号跳转拿到的就是它）：
 * 这时传入 line（源文件行号），只有目标行确实在被藏起来的部分才展开 ——
 * 跳到长代码块开头不该顺手把整块摊开。
 */
export function revealFolded(node: Node | null | undefined, line?: number): boolean {
  if (!node) return false;
  const el = node instanceof Element ? node : node.parentElement;
  if (!el) return false;
  let cb = el.closest<HTMLElement>(FOLDED);
  if (!cb) {
    // 行号跳转的目标是外层包装块，代码块是它的直接子节点
    cb = el.querySelector<HTMLElement>(`:scope > ${FOLDED}`);
    if (!cb) return false;
    const start = Number((el as HTMLElement).dataset?.line);
    // 围栏行占 start，代码从 start + 1 开始；露出的部分里就不用展开
    if (line !== undefined && start > 0 && line <= start + FOLD_PREVIEW_LINES) return false;
  }
  cb.removeAttribute("data-folded");
  cb.dispatchEvent(new CustomEvent(UNFOLD_EVENT));
  return true;
}
