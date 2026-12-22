/** 栏间拖拽分隔条。热区 5px，静止时不可见，hover / 拖动时才显形。 */
import { useRef } from "react";

import "./Resizer.css";

interface Props {
  width: number;
  min: number;
  max: number;
  onResize: (w: number) => void;
  /** 双击分隔条回到的宽度，即这一栏首次启动时的默认宽度 */
  initial: number;
  /**
   * 默认向右拖变宽（左侧栏）。右侧栏设 true：向左拖变宽。
   */
  reverse?: boolean;
}

export function Resizer({ width, min, max, onResize, initial, reverse }: Props) {
  const startX = useRef(0);
  const startW = useRef(0);
  const dragging = useRef(false);

  return (
    <div
      className="resizer"
      role="separator"
      aria-orientation="vertical"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        startX.current = e.clientX;
        startW.current = width;
        dragging.current = true;
        document.body.classList.add("resizing");
      }}
      onPointerMove={(e) => {
        if (!dragging.current) return;
        const delta = e.clientX - startX.current;
        const next = Math.min(
          max,
          Math.max(min, startW.current + (reverse ? -delta : delta)),
        );
        // 指针坐标可能带小数，而 Rust 侧的宽度是 u32：不取整的话整次保存会被拒掉，宽度就记不住
        onResize(Math.round(next));
      }}
      onPointerUp={(e) => {
        dragging.current = false;
        e.currentTarget.releasePointerCapture(e.pointerId);
        document.body.classList.remove("resizing");
      }}
      // 双击回到默认宽度，比反复拖快
      onDoubleClick={() => onResize(initial)}
    />
  );
}
