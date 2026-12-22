/**
 * 系统栏 —— 横贯窗口顶部的一条，左段对着栏 1 + 栏 2，右段是标签栏。
 *
 * 三个职责：
 *   1) **给系统窗口按钮让位**。macOS 的红绿灯在左上、Windows 的最小化/最大化/关闭
 *      在右上，两侧留白方向相反，所以留白宽度由 Rust 报告的平台决定，
 *      而不是写死一边。
 *   2) **提供足够大的拖动区**。左段空白、标签栏右侧的空白都是 `data-tauri-drag-region`；
 *      按钮和标签不带这个属性，点下去是点击而不是拖窗口。
 *   3) **标签栏对齐栏 1 的分割线**：左段宽度跟着栏 1 的列宽走，第一个标签的左边缘落在
 *      栏 1 / 栏 2 的分割线上 —— 标签栏横跨栏 2 + 栏 3，也就是「工程之外」的整块区域。
 *      栏 1 收起后左段缩成按钮本身的宽度，标签跟着滑过去。
 *      工程列表不钉住（默认）时没有栏 1，左段改对齐栏 2 的分割线，标签只在正文上方。
 *      对齐靠的是宽度，系统栏自己不画竖线；第一个标签左边那条线是标签栏的（见 TabStrip.css），
 *      没有标签时不出现。
 *
 * 左段放折叠按钮：搜索入口移到最右侧，标签栏居中撑满，让标签成为视觉主体。
 */
import { tr } from "../i18n";
import { PanelLeftClose, PanelLeftOpen, Search } from "lucide-react";
import { ICON_LG } from "../ui/iconSize";

import { useStore } from "../store";
import { TabStrip } from "./TabStrip";

import "./TitleBar.css";
import { kbd } from "../lib/keys";

export function TitleBar() {
  const setPaletteOpen = useStore((s) => s.setPaletteOpen);
  const toggleSidebar = useStore((s) => s.toggleSidebar);
  // 左段的右边缘对齐「标签之外」那一栏的分割线：钉住时是栏 1（标签横跨栏 2 + 正文），
  // 不钉时是栏 2（标签只在正文上方 —— 标签本来就是正文的）。
  // 分割线是那一栏宽度内的最后 1px，左段少占这 1px 让给标签栏的左边线，两条线才对得齐
  const sideW = useStore((s) => (s.railPinned ? s.railW : s.listW) - 1);
  const hidden = useStore((s) => s.sidebarCollapsed || s.focusMode);

  return (
    <header className="sysbar" data-tauri-drag-region>
      <div
        className={`sysbar-side${hidden ? " collapsed" : ""}`}
        data-tauri-drag-region
        style={hidden ? undefined : { width: sideW }}
      >
        <button
          className="sysbar-btn"
          onClick={toggleSidebar}
          title={kbd(hidden ? tr("Show sidebar (⌘B)") : tr("Hide sidebar (⌘B)"))}
        >
          {hidden ? <PanelLeftOpen size={ICON_LG} /> : <PanelLeftClose size={ICON_LG} />}
        </button>
      </div>
      <TabStrip />
      <div className="sysbar-tail" data-tauri-drag-region>
        <button className="sysbar-search" onClick={() => setPaletteOpen(true)} title={kbd(tr("Search (⌘K)"))}>
          <Search size={ICON_LG} />
          <kbd>{kbd("⌘K")}</kbd>
        </button>
      </div>
    </header>
  );
}
