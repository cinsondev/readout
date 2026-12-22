/**
 * 图表全屏查看器。
 *
 * 打开时铺满整个窗口而不是弹一个固定开本的框：要解决的正是「正文太窄、图被缩到看不清」，
 * 框越大越好。操作照搬设计工具的习惯（Figma / Sketch）：拖动或双指滑动 = 平移，
 * 双指捏合或 ⌘+滚轮 = 以指针为中心缩放，双击在「适应窗口」与「放大到指针处」之间来回。
 * 鼠标滚轮不直接缩放 —— 触控板的双指滑动与滚轮是同一种事件，分不开，按平移处理更不容易误触。
 *
 * 缩放改的是 SVG 的宽高而不是 CSS transform 的 scale：后者在 WebKit 下按图层位图放大，
 * 放大后文字是糊的；改宽高每次都按矢量重绘，放到 800% 字也是清楚的。
 *
 * 一篇文档常有好几张图（架构、时序、状态），打开时把整篇的图都收进来，← → 前后翻；
 * 关掉时正文滚到最后看的那张，读者回来就在原处。
 */
import { tr } from "../i18n";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Minus, Plus, Scan, X } from "lucide-react";
import { ICON_LG } from "../ui/iconSize";

import { useStore } from "../store";
import { DiagramActions, diagramAt } from "./Mermaid";
import { renderMermaid, svgSize } from "./mermaidRender";

import "./MermaidViewer.css";
import { kbd } from "../lib/keys";

const MIN_SCALE = 0.1;
const MAX_SCALE = 8;
/** 按钮 / 键盘每步缩放倍率 */
const STEP = 1.25;
/** 适应窗口时四周留白；底部要让出缩放条 */
const PAD = { x: 64, top: 28, bottom: 76 };
/** 平移的边界：图至少还有这么多露在可视区内，不会被拖丢 */
const KEEP = 80;
/** 小图适应窗口时最多放大到这个倍数，三五个节点的图撑满屏幕反而难读 */
const FIT_CAP = 2;

/** 操作提示每次启动只出现一次：教会了就别再挡着 */
let hinted = false;

interface View {
  s: number;
  x: number;
  y: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function MermaidViewer() {
  const view = useStore((s) => s.diagramView);
  if (!view || view.items.length === 0) return null;
  return <Viewer />;
}

function Viewer() {
  const { items, index } = useStore((s) => s.diagramView)!;
  const setDiagramView = useStore((s) => s.setDiagramView);
  const dark = useStore((s) => s.dark);
  const activeKey = useStore((s) => s.activeKey);
  const item = items[Math.min(index, items.length - 1)];

  const stageRef = useRef<HTMLDivElement>(null);
  const svgHost = useRef<HTMLDivElement>(null);
  const [html, setHtml] = useState<{ svg: string; index: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>({ s: 1, x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [hint, setHint] = useState(!hinted);

  /** 图的自然尺寸（viewBox） */
  const size = useRef({ w: 1, h: 1 });
  /** 当前是否处于「适应窗口」：是的话窗口尺寸变了就重新适应，用户自己缩放过就不动 */
  const fitted = useRef(true);
  /** 已经为哪张图做过首次适应。切主题重绘同一张图时保留用户的缩放与位置 */
  const fittedFor = useRef(-1);
  const openedAt = useRef(index);
  const openedKey = useRef(activeKey);

  const close = useCallback(() => {
    const { diagramView } = useStore.getState();
    setDiagramView(null);
    // 翻到了别的图：正文跟过去，关掉后读者就停在刚看的那张
    if (diagramView && diagramView.index !== openedAt.current) {
      diagramAt(diagramView.index)?.scrollIntoView({ block: "center" });
    }
  }, [setDiagramView]);

  const go = useCallback(
    (delta: number) => {
      const next = index + delta;
      if (next >= 0 && next < items.length) setDiagramView({ items, index: next });
    },
    [index, items, setDiagramView],
  );

  // 正文换了篇（⌃Tab、⌘W、菜单切标签），查看器里的图就不再属于当前文档
  useEffect(() => {
    if (activeKey !== openedKey.current) setDiagramView(null);
  }, [activeKey, setDiagramView]);

  useEffect(() => {
    if (!hint) return;
    hinted = true;
    const t = setTimeout(() => setHint(false), 3200);
    return () => clearTimeout(t);
  }, [hint]);

  // —— 渲染 ——
  useEffect(() => {
    let alive = true;
    setError(null);
    renderMermaid(item.code, { dark })
      .then((svg) => alive && setHtml({ svg, index }))
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [item.code, dark, index]);

  const fitView = useCallback((): View | null => {
    const stage = stageRef.current;
    if (!stage) return null;
    const { w, h } = size.current;
    const aw = Math.max(1, stage.clientWidth - PAD.x * 2);
    const ah = Math.max(1, stage.clientHeight - PAD.top - PAD.bottom);
    const s = clamp(Math.min(aw / w, ah / h, FIT_CAP), MIN_SCALE, MAX_SCALE);
    return {
      s,
      x: (stage.clientWidth - w * s) / 2,
      y: PAD.top + (ah - h * s) / 2,
    };
  }, []);

  const fit = useCallback(() => {
    const v = fitView();
    if (!v) return;
    fitted.current = true;
    setView(v);
  }, [fitView]);

  /** 让图至少有一截留在可视区里 */
  const bounded = useCallback((v: View): View => {
    const stage = stageRef.current;
    if (!stage) return v;
    const { w, h } = size.current;
    return {
      s: v.s,
      x: clamp(v.x, KEEP - w * v.s, stage.clientWidth - KEEP),
      y: clamp(v.y, KEEP - h * v.s, stage.clientHeight - KEEP),
    };
  }, []);

  /**
   * 以 (px, py)（可视区坐标，缺省为中心）为不动点缩放，目标倍率由当前倍率算出。
   * 走 setView 的函数式更新：一帧里来好几个捏合事件时，每个都基于上一个的结果。
   */
  const zoom = useCallback(
    (target: (s: number) => number, px?: number, py?: number) => {
      const stage = stageRef.current;
      if (!stage) return;
      fitted.current = false;
      const cx = px ?? stage.clientWidth / 2;
      const cy = py ?? stage.clientHeight / 2;
      setView((v) => {
        const ns = clamp(target(v.s), MIN_SCALE, MAX_SCALE);
        const k = ns / v.s;
        return bounded({ s: ns, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k });
      });
    },
    [bounded],
  );
  const zoomTo = useCallback(
    (s: number, px?: number, py?: number) => zoom(() => s, px, py),
    [zoom],
  );
  const zoomBy = useCallback(
    (factor: number, px?: number, py?: number) => zoom((s) => s * factor, px, py),
    [zoom],
  );

  const pan = useCallback(
    (dx: number, dy: number) => {
      fitted.current = false;
      setView((v) => bounded({ s: v.s, x: v.x + dx, y: v.y + dy }));
    },
    [bounded],
  );

  // 把渲染结果放进 React 不管的容器（理由同正文里的图），新图先适应窗口
  useLayoutEffect(() => {
    const host = svgHost.current;
    if (!host || !html) return;
    host.innerHTML = html.svg;
    const svg = host.querySelector("svg");
    if (!svg) return;
    // mermaid 给的 max-width 会把图卡在自然宽度，放大不上去
    svg.removeAttribute("style");
    size.current = svgSize(svg);
    if (fittedFor.current !== html.index) {
      fittedFor.current = html.index;
      fit();
    }
  }, [html, fit]);

  // 缩放体现在 SVG 宽高上（矢量重绘），位置走 transform
  useLayoutEffect(() => {
    const svg = svgHost.current?.querySelector("svg");
    if (!svg) return;
    svg.setAttribute("width", String(size.current.w * view.s));
    svg.setAttribute("height", String(size.current.h * view.s));
  }, [view.s, html]);

  // 窗口尺寸变化：还在适应状态就重新适应，否则只保证图没被甩出视野
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const ro = new ResizeObserver(() => {
      if (fitted.current) fit();
      else setView((v) => bounded(v));
    });
    ro.observe(stage);
    return () => ro.disconnect();
  }, [fit, bounded]);

  // 滚轮 / 触控板。要 preventDefault，React 的 onWheel 是 passive 的，只能自己挂
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? stage.clientHeight : 1;
      if (e.ctrlKey || e.metaKey) {
        // 触控板捏合在 WebKit 里是带 ctrlKey 的滚轮事件，增量很小；鼠标 ⌘+滚轮一格约 100，要截一下
        const d = clamp(e.deltaY * unit, -40, 40);
        const r = stage.getBoundingClientRect();
        zoomBy(Math.exp(-d * 0.01), e.clientX - r.left, e.clientY - r.top);
      } else {
        pan(-e.deltaX * unit, -e.deltaY * unit);
      }
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [zoomBy, pan]);

  // 键盘。挂在捕获阶段并截停：查看器盖住了整个界面，按键不该漏到下面的正文、查找条、标签栏
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 单按修饰键（准备 ⌘+滚轮缩放时）也会来 keydown，不能当成快捷键
      if (e.key === "Meta" || e.key === "Control" || e.key === "Shift" || e.key === "Alt") return;
      const mod = e.metaKey || e.ctrlKey;
      const zoomKey = (k: string) => {
        if (k === "=" || k === "+") zoomBy(STEP);
        else if (k === "-" || k === "_") zoomBy(1 / STEP);
        else if (k === "0") fit();
        else if (k === "1") zoomTo(1);
        else return false;
        return true;
      };
      if (mod) {
        // ⌘= / ⌘- / ⌘0 是系统级的缩放习惯；其余全局快捷键（⌘K、⌘,…）会在下面开出东西，
        // 先关掉查看器再放行，否则开出来的浮层被压在查看器底下
        if (zoomKey(e.key)) {
          e.preventDefault();
          e.stopPropagation();
        } else if (e.key.toLowerCase() !== "c") {
          setDiagramView(null);
        }
        return;
      }
      if (e.key === "Tab") return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") close();
      else if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "ArrowRight") go(1);
      else zoomKey(e.key);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [close, go, fit, zoomBy, zoomTo, setDiagramView]);

  // —— 拖动平移 ——
  const drag = useRef<{ x: number; y: number; id: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    pan(e.clientX - d.x, e.clientY - d.y);
    d.x = e.clientX;
    d.y = e.clientY;
  };
  const endDrag = (e: React.PointerEvent) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    const stage = stageRef.current;
    const fv = fitView();
    if (!stage || !fv) return;
    // 还在适应状态 → 放大到指针处看细节；已经放大过 → 回到全貌
    if (fitted.current || Math.abs(view.s - fv.s) < 0.01) {
      const r = stage.getBoundingClientRect();
      zoomTo(Math.max(1, fv.s * 2), e.clientX - r.left, e.clientY - r.top);
    } else {
      fit();
    }
  };

  const pct = Math.round(view.s * 100);
  const total = items.length;

  return (
    <div className="mv" role="dialog" aria-modal="true" aria-label={tr("Full-screen diagram")}>
      <header className="mv-head" data-tauri-drag-region>
        <div className="mv-title" data-tauri-drag-region>
          <span className="mv-section">{item.section || tr("Diagram")}</span>
          {total > 1 && (
            <span className="mv-count">
              {index + 1} / {total}
            </span>
          )}
        </div>
        <div className="mv-actions">
          <DiagramActions code={item.code} size={ICON_LG} />
          <span className="mv-sep" />
          <button className="dg-btn" onClick={close} title={tr("Close (Esc)")}>
            <X size={ICON_LG} />
          </button>
        </div>
      </header>

      <div
        className={`mv-stage${dragging ? " dragging" : ""}`}
        ref={stageRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={onDoubleClick}
        // 点阵背景跟着图一起移动：拖的时候能感到「整张画布在动」，而不是只有图在漂
        style={{ backgroundPosition: `${view.x}px ${view.y}px` }}
      >
        {error ? (
          <div className="mv-error">
            <div className="mermaid-error-title">{tr("Diagram syntax error")}</div>
            <pre>{error}</pre>
          </div>
        ) : (
          <div
            className="mv-svg"
            ref={svgHost}
            style={{ transform: `translate(${view.x}px, ${view.y}px)` }}
          />
        )}

        {index > 0 && (
          <button
            className="mv-nav prev"
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={() => go(-1)}
            title={tr("Previous: {0} (←)", items[index - 1].section || tr("Diagram"))}
          >
            {/* 不走 iconSize 三档：贴在全屏两侧的翻页大箭头，要在整张图上一眼找到 */}
            <ChevronLeft size={20} />
          </button>
        )}
        {index < total - 1 && (
          <button
            className="mv-nav next"
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={() => go(1)}
            title={tr("Next: {0} (→)", items[index + 1].section || tr("Diagram"))}
          >
            <ChevronRight size={20} />
          </button>
        )}

        {hint && <div className="mv-hint">{kbd(tr("Drag to pan · Pinch or ⌘ + scroll to zoom · Double-click to enlarge"))}</div>}

        <div
          className="mv-zoom"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <button className="dg-btn" onClick={() => zoomBy(1 / STEP)} title={tr("Zoom out (-)")}>
            <Minus size={ICON_LG} />
          </button>
          <button
            className="mv-pct"
            onClick={() => (fitted.current ? zoomTo(1) : fit())}
            title={fitted.current ? tr("Actual size (1)") : tr("Fit to window (0)")}
          >
            {pct}%
          </button>
          <button className="dg-btn" onClick={() => zoomBy(STEP)} title={tr("Zoom in (+)")}>
            <Plus size={ICON_LG} />
          </button>
          <span className="mv-sep" />
          <button className="dg-btn" onClick={fit} title={tr("Fit to window (0)")}>
            <Scan size={ICON_LG} />
          </button>
          <button className="mv-one" onClick={() => zoomTo(1)} title={tr("Actual size (1)")}>
            1:1
          </button>
        </div>
      </div>
    </div>
  );
}
