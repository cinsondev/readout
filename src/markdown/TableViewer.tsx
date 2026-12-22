/**
 * 表格全屏查看。
 *
 * 正文栏再宽也就八九百像素，十列的表只能横向一截一截地滚。全屏把整个窗口给它：
 * 表格按自然宽度排（长说明列仍有上限，不拉成一整行），表头吸顶、首列冻结，上下左右都能滚。
 *
 * 状态留在 MdTable 里而不是 store：表格内容就是 MdTable 手里的 children，再渲染一份
 * portal 到 body 即可，不用像图表那样把源码收进全局。portal 会把合成事件沿 React 树
 * 冒泡回正文（正文的点击会做高亮命中、滚轮会把预览标签转正），所以在根上全部截停。
 */
import { tr } from "../i18n";
import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { ICON_LG } from "../ui/iconSize";

import { useStore } from "../store";
import type { TablePlan } from "./tableLayout";

import "./Table.css";

const stop = (e: SyntheticEvent) => e.stopPropagation();

/** 冒泡回正文会触发正文逻辑的合成事件 */
const STOP = {
  onClick: stop,
  onDoubleClick: stop,
  onAuxClick: stop,
  onMouseDown: stop,
  onMouseUp: stop,
  onMouseMove: stop,
  onPointerDown: stop,
  onPointerUp: stop,
  onContextMenu: stop,
  onWheel: stop,
  onKeyDown: stop,
};

interface Props {
  title: string;
  plan: TablePlan;
  onClose: () => void;
  children: ReactNode;
}

export function TableViewer({ title, plan, onClose, children }: Props) {
  const activeKey = useStore((s) => s.activeKey);
  const openedKey = useRef(activeKey);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);

  // 正文换了篇（⌃Tab、⌘W、点了表格里的文档链接），这张表就不再属于当前文档
  useEffect(() => {
    if (activeKey !== openedKey.current) onClose();
  }, [activeKey, onClose]);

  // 打开即把焦点给滚动区：方向键、空格、PageDown 直接滚表格，不用先点一下
  useEffect(() => {
    scrollRef.current?.focus({ preventScroll: true });
  }, []);

  // 键盘挂在捕获阶段并截停：查看器盖住了整个界面，按键不该漏到下面的正文、查找条、标签栏。
  // 只停传播不阻止默认行为，方向键滚动、⌘C 复制照常
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Meta" || e.key === "Control" || e.key === "Shift" || e.key === "Alt") return;
      if (e.metaKey || e.ctrlKey) {
        // 其余全局快捷键（⌘K、⌘F、⌘,…）会在下面开出东西，先关掉查看器再放行，否则被压在底下
        if (e.key.toLowerCase() !== "c") onClose();
        return;
      }
      if (e.key === "Tab") return;
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const cols = plan.cols.length;
  const cls = ["tv"];
  if (plan.freeze) cls.push("is-freeze");
  if (scrolled) cls.push("is-scrolled");

  return createPortal(
    <div className={cls.join(" ")} role="dialog" aria-modal="true" aria-label={tr("Full-screen table")} {...STOP}>
      <header className="tv-head" data-tauri-drag-region>
        <div className="tv-title" data-tauri-drag-region>
          <span className="tv-section">{title || tr("Table")}</span>
          <span className="tv-count">
            {tr("{0} {0|row|rows} · {1} {1|column|columns}", plan.rows, cols)}
          </span>
        </div>
        <button className="dg-btn" onClick={onClose} title={tr("Close (Esc)")}>
          <X size={ICON_LG} />
        </button>
      </header>
      <div
        className="tv-scroll"
        ref={scrollRef}
        tabIndex={-1}
        onScroll={(e) => setScrolled(e.currentTarget.scrollLeft > 0)}
      >
        {/* 借 markdown-body 的行内排版（链接、行内代码）；开本相关的属性在 Table.css 里覆盖掉 */}
        <div className="markdown-body tv-body">
          <table className="md-table">{children}</table>
        </div>
      </div>
    </div>,
    document.body,
  );
}
