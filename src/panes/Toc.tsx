/**
 * 右侧章节目录，只画列表。
 *
 * 标题由 `useHeadings`（useTocPanel.ts）从渲染后的 DOM 里抓好再传进来：面板自动收起时
 * 这个组件不挂载，可标题数正是「要不要收起」的依据，所以抓取不能放在这里。
 * 外壳（`.toc` 容器与「目录 | 标注」切换头）在 SidePanel 里。
 */
import { tr } from "../i18n";
import { useEffect, useRef, useState } from "react";

import type { Heading } from "./useTocPanel";

import "./Toc.css";

/** 只在正文容器里找标题：`## Root` 的 id 是 `root`，全局查会命中应用自己的挂载点。 */
function byId(container: HTMLElement | null, id: string): Element | null {
  return container?.querySelector(`[id="${CSS.escape(id)}"]`) ?? null;
}

export function Toc({ container, items }: { container: HTMLElement | null; items: Heading[] }) {
  const [active, setActive] = useState<string | null>(items[0]?.id ?? null);
  const activeRef = useRef<string | null>(null);

  // 滚动高亮：取当前视口上方最近的一个标题
  useEffect(() => {
    activeRef.current = null;
    if (!container || items.length === 0) {
      setActive(null);
      return;
    }
    const scroller = container.closest(".cp-scroll") ?? container;

    const onScroll = () => {
      const top = scroller.getBoundingClientRect().top + 80;
      let current = items[0]?.id ?? null;
      for (const it of items) {
        const el = byId(container, it.id);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= top) current = it.id;
        else break;
      }
      if (current !== activeRef.current) {
        activeRef.current = current;
        setActive(current);
      }
    };

    scroller.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [container, items]);

  // 只有一个标题时目录没有价值，但面板位置还在（标注段要用，或用户主动展开了短文），给一句说明
  if (items.length < 2) return <div className="sp-empty">{tr("No sections on this page")}</div>;

  return (
    <ul>
      {items.map((it) => (
        <li key={it.id} className={`toc-l${it.level}${it.id === active ? " active" : ""}`}>
          <button
            onClick={() =>
              byId(container, it.id)?.scrollIntoView({ behavior: "smooth", block: "start" })
            }
            title={it.text}
          >
            {it.text}
          </button>
        </li>
      ))}
    </ul>
  );
}
