/**
 * 主视图骨架：[工程（钉住时）] | 文档 | 正文，最下面一条贯穿全宽的底栏。
 *
 * 工程列表默认不常驻：切工程是「选一次、读很久」的低频动作，常驻一列等于永久让出
 * 正文的宽度。不钉时由栏 2 顶部的切换器（`ProjectSwitcher`，⌘O）承担；频繁跨工程的人
 * 可以在切换器里钉住，退回原来的常驻栏 1。
 *
 * 专注模式（⌘.）只留标签栏和正文：侧栏照「收起」的方式滑出去，目录由 SidePanel 自己藏。
 */
import { tr } from "../i18n";
import { ErrorBoundary } from "../ui/ErrorBoundary";
import { Minimize2 } from "lucide-react";
import { ICON_SM } from "../ui/iconSize";

import { MemoryList } from "../memory/MemoryList";
import { MemoryPane } from "../memory/MemoryPane";
import { ContentPane } from "../panes/ContentPane";
import { FontHud } from "../components/FontHud";
import { DocListPane } from "../panes/DocListPane";
import { ProjectPane } from "../panes/ProjectPane";
import { ProjectSwitcher } from "../panes/ProjectSwitcher";
import { activeTabOf, LIST_DEFAULT, RAIL_DEFAULT, useStore } from "../store";
import { Resizer } from "./Resizer";
import { StatusBar } from "./StatusBar";

import "./ThreeColumn.css";
import { kbd } from "../lib/keys";

/** 栏 1 的最小宽度。再窄就放不下折叠按钮 + 空间名，工程名也会全变成省略号。 */
const RAIL_MIN = 160;

/** 分隔条在布局里净占的宽度：5px 热区左右各 -2px 外边距骑在分割线上，剩 1px（见 Resizer.css） */
const RESIZER_W = 1;

export function ThreeColumn() {
  const railW = useStore((s) => s.railW);
  const listW = useStore((s) => s.listW);
  const setColumnWidths = useStore((s) => s.setColumnWidths);
  const collapsed = useStore((s) => s.sidebarCollapsed || s.focusMode);
  const focusMode = useStore((s) => s.focusMode);
  const toggleFocusMode = useStore((s) => s.toggleFocusMode);
  const pinned = useStore((s) => s.railPinned);
  const listView = useStore((s) => s.listView);
  // 记忆标签的正文是记忆视图，不走文档那套（高亮、目录、阅读进度都不适用）
  const memTab = useStore((s) => activeTabOf(s)?.memory ?? false);
  const activeKey = useStore((s) => s.activeKey);

  // 收起是把左侧整块向左滑出窗口（负外边距），而不是压窄宽度：
  // 各栏自身宽度不变，滑动过程中列表不会被挤得逐帧折行
  const sideW = (pinned ? railW + RESIZER_W : 0) + listW + RESIZER_W;

  return (
    <div className="workbench">
      {/* 收起只是藏起来而不是卸载：展开时栏 2 的滚动位置等现场都还在 */}
      <div className={`shell${collapsed ? " collapsed" : ""}`}>
        <div className="side" style={{ marginLeft: collapsed ? -sideW : 0 }}>
          {pinned && (
            <>
              <div className="col col-rail" style={{ width: railW }}>
                <ProjectPane />
              </div>
              {/* 下限要放得下空间切换器和系统栏左段的折叠按钮（红绿灯占 82px） */}
              <Resizer
                width={railW}
                min={RAIL_MIN}
                max={360}
                initial={RAIL_DEFAULT}
                onResize={(w) => setColumnWidths(w, listW)}
              />
            </>
          )}
          <div className="col col-list" style={{ width: listW }}>
            {!pinned && <ProjectSwitcher />}
            {listView === "memory" ? <MemoryList /> : <DocListPane />}
          </div>
          <Resizer
            width={listW}
            min={200}
            max={520}
            initial={LIST_DEFAULT}
            onResize={(w) => setColumnWidths(railW, w)}
          />
        </div>
        <div className="col col-content">
          <ErrorBoundary scope="content" resetKey={activeKey}>
            {memTab ? <MemoryPane /> : <ContentPane />}
          </ErrorBoundary>
          <FontHud />
          {focusMode && (
            <button className="focus-exit" onClick={toggleFocusMode} title={kbd(tr("Exit focus mode (⌘.)"))}>
              <Minimize2 size={ICON_SM} />
              {tr("Exit focus mode")}
            </button>
          )}
        </div>
      </div>
      <StatusBar />
    </div>
  );
}
