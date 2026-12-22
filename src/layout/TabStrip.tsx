/**
 * 标签栏。一个标签 = 一篇打开的文档，规则见 store 的 `openDoc` / `placeTab`。
 *
 * 交互对齐浏览器与编辑器的肌肉记忆：按下即切换（不等松开）、中键关闭、
 * 双击把预览标签转正、拖动换位、右键出「关闭 / 关闭其他 / 关闭右侧」。
 * 标签多了先等比收窄，窄到下限再横向滚动，滚轮竖着拨也能滚。
 * 标签栏右侧永远留一段空白给窗口拖动 —— 标签开满时整条系统栏也还拖得动。
 *
 * 拖动排序走 ui/Sortable：移动 5px 才算拖动，按下即切换因此不受影响；
 * 只许横向移动，且不出标签栏。
 */
import { tr } from "../i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Brain, ChevronDown, Eye, X } from "lucide-react";
import { ICON_LG, ICON_SM } from "../ui/iconSize";

import { useStore, type Tab } from "../store";
import { ContextMenu } from "../ui/ContextMenu";
import { SortableList, useSortableItem } from "../ui/Sortable";

import "./TabStrip.css";
import { kbd } from "../lib/keys";

export function TabStrip() {
  const tabs = useStore((s) => s.tabs);
  const activeKey = useStore((s) => s.activeKey);
  const config = useStore((s) => s.config);
  const moveTab = useStore((s) => s.moveTab);
  const closeTab = useStore((s) => s.closeTab);
  const closeOtherTabs = useStore((s) => s.closeOtherTabs);
  const closeTabsToRight = useStore((s) => s.closeTabsToRight);
  const activateTab = useStore((s) => s.activateTab);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ key: string; x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  // 「全部标签」列表的位置；null = 没开
  const [list, setList] = useState<{ x: number; y: number } | null>(null);
  const closeList = useCallback(() => setList(null), []);
  // 哪一侧还有被滚出视野的标签：两端画渐隐，并决定要不要露出「全部标签」按钮
  const [fade, setFade] = useState({ l: false, r: false });

  const keys = useMemo(() => tabs.map((t) => t.key), [tabs]);

  // 标题撞车的标签后面缀上工程名：每个工程都有一篇「README」
  const dupTitles = useMemo(() => {
    const seen = new Set<string>();
    const dup = new Set<string>();
    for (const t of tabs) {
      if (seen.has(t.title)) dup.add(t.title);
      seen.add(t.title);
    }
    return dup;
  }, [tabs]);

  // 当前标签滚进视野：从栏 2 打开一篇时，它可能被插在一排标签的最右边
  useEffect(() => {
    if (!activeKey) return;
    scrollRef.current
      ?.querySelector<HTMLElement>(".tab.active")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeKey, tabs.length]);

  // 量一次两侧是否有溢出。滚动、标签增减、窗口 / 列宽变化都会改变答案，
  // 所以除了 scroll 事件还挂一个 ResizeObserver；1px 的容差挡住亚像素抖动
  const measure = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const l = el.scrollLeft > 1;
    const r = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setFade((f) => (f.l === l && f.r === r ? f : { l, r }));
  }, []);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    el.addEventListener("scroll", measure, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [measure, tabs.length]);

  // 菜单开着时标签被别处关掉了（⌘W），菜单跟着消失
  const menuIdx = menu ? tabs.findIndex((t) => t.key === menu.key) : -1;

  return (
    <div className="tabs" data-tauri-drag-region>
      <div
        className={`tabs-scroll${fade.l ? " fade-l" : ""}${fade.r ? " fade-r" : ""}`}
        ref={scrollRef}
        role="tablist"
        onWheel={(e) => {
          // 触控板横扫自己会滚；鼠标滚轮只有竖向，换算成横向
          if (e.deltaX === 0 && scrollRef.current) scrollRef.current.scrollLeft += e.deltaY;
        }}
      >
        <SortableList ids={keys} axis="x" onMove={moveTab}>
          {tabs.map((t) => {
            const project = t.externalDir
              ? null
              : (config?.projects.find((p) => p.id === t.projectId)?.name ?? "");
            return (
              <TabItem
                key={t.key}
                tab={t}
                active={t.key === activeKey}
                hint={dupTitles.has(t.title) ? (project ?? tr("Quick look")) : ""}
                where={
                  t.externalDir
                    ? `${t.externalDir}/${t.rel}`
                    : t.memory
                      ? tr("{0} · agent memory", project)
                      : `${project}/${t.rel}`
                }
                onMenu={(x, y) => setMenu({ key: t.key, x, y })}
              />
            );
          })}
        </SortableList>
      </div>

      {(fade.l || fade.r) && (
        <button
          className="tabs-more"
          title={tr("All tabs")}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setList({ x: r.left, y: r.bottom + 2 });
          }}
        >
          <ChevronDown size={ICON_LG} />
        </button>
      )}

      {list && (
        <ContextMenu
          x={list.x}
          y={list.y}
          onClose={closeList}
          items={tabs.map((t) => ({
            label: t.title,
            hint: t.key === activeKey ? tr("Current") : undefined,
            onSelect: () => activateTab(t.key),
          }))}
        />
      )}

      {menu && menuIdx >= 0 && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={closeMenu}
          items={[
            { label: tr("Close"), hint: kbd("⌘W"), onSelect: () => closeTab(menu.key) },
            "sep",
            {
              label: tr("Close other tabs"),
              disabled: tabs.length <= 1,
              onSelect: () => closeOtherTabs(menu.key),
            },
            {
              label: tr("Close tabs to the right"),
              disabled: menuIdx === tabs.length - 1,
              onSelect: () => closeTabsToRight(menu.key),
            },
          ]}
        />
      )}
    </div>
  );
}

function TabItem({
  tab,
  active,
  hint,
  where,
  onMenu,
}: {
  tab: Tab;
  active: boolean;
  /** 标题重名时的补充说明（工程名） */
  hint: string;
  /** 悬停提示里的完整位置 */
  where: string;
  onMenu: (x: number, y: number) => void;
}) {
  const activateTab = useStore((s) => s.activateTab);
  const closeTab = useStore((s) => s.closeTab);
  const pinTab = useStore((s) => s.pinTab);
  const { listeners, setNodeRef, style, isDragging } = useSortableItem(tab.key);

  const cls = `tab${active ? " active" : ""}${tab.preview ? " preview" : ""}${
    isDragging ? " dragging" : ""
  }`;
  const tip = `${tab.title}\n${where}${tab.externalDir ? tr("\nQuick look, not mounted") : ""}${
    tab.preview ? tr("\nPreview: double-click the tab to pin it") : ""
  }`;

  return (
    <div
      ref={setNodeRef}
      {...listeners}
      className={cls}
      role="tab"
      aria-selected={active}
      // 拖动中不显示悬停提示，免得它跟着指针盖住相邻标签
      title={isDragging ? undefined : tip}
      style={style}
      onMouseDown={(e) => {
        if (e.button === 0) activateTab(tab.key);
        // 中键按下时 webview 会进入自动滚动模式，先拦掉
        else if (e.button === 1) e.preventDefault();
      }}
      onAuxClick={(e) => {
        if (e.button === 1) closeTab(tab.key);
      }}
      onDoubleClick={() => pinTab(tab.key)}
      onContextMenu={(e) => {
        // 与浏览器一致：右键不切换标签，只对它弹菜单
        e.preventDefault();
        onMenu(e.clientX, e.clientY);
      }}
    >
      {tab.externalDir && <Eye size={ICON_SM} className="tab-icon tab-ext" />}
      {tab.memory && <Brain size={ICON_SM} className="tab-icon tab-mem" />}
      <span className="tab-label">
        <span className="tab-title">{tab.title}</span>
        {hint && <span className="tab-hint">· {hint}</span>}
      </span>
      <button
        className="tab-close"
        title={kbd(tr("Close (⌘W)"))}
        // 别让按下关闭按钮先把这个标签激活一次，也别让它被当成拖动的起点
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          closeTab(tab.key);
        }}
      >
        <X size={ICON_SM} />
      </button>
    </div>
  );
}
