/** 组件映射里共用的 hast 小工具。单独成文件，免得各元素组件与 Renderer 互相 import。 */

interface Positioned {
  position?: { start: { line: number }; end?: { line: number } };
}

/** 组件映射里拿到的 node 可能带 position，取行号给自定义容器用。 */
export function lineOf(node: unknown): number | undefined {
  return (node as Positioned | undefined)?.position?.start.line;
}

/** 结束行号。自定义容器也要带上，「复制给 agent」靠它算选区横跨的行范围。 */
export function lineEndOf(node: unknown): number | undefined {
  return (node as Positioned | undefined)?.position?.end?.line;
}
