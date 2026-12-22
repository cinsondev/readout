/**
 * 应用外壳：启动（读配置、预热高亮器）、几路全局监听、全局快捷键，以及三栏之外的各个浮层。
 *
 * 没有路由 —— 只有三栏一个界面，其余交互都是浮层，开关状态全在 store 里。
 * 快捷键集中在这里的一个 keydown 里而不是散在各组件：谁先判断、谁吞掉事件只有一处说了算
 * （⌥⌘B 必须先于 ⌘B，⌃Tab 必须先于 mod 判断）。
 */
import { tr } from "./i18n";
import { useEffect } from "react";

import { ThreeColumn } from "./layout/ThreeColumn";
import { TitleBar } from "./layout/TitleBar";
import { SpaceManager } from "./spaces/SpaceManager";
import { SettingsModal } from "./settings/SettingsModal";
import { CommandPalette } from "./search/CommandPalette";
import { ProjectSwitcherPopover } from "./panes/ProjectSwitcher";
import { Toast } from "./ui/Toast";
import { MermaidViewer } from "./markdown/MermaidViewer";
import { initHighlighter } from "./markdown/highlighter";
import {
  closeActiveTab,
  useStore,
  watchMenu,
  watchOpenedFiles,
  watchSystemTheme,
  watchWindowFocus,
} from "./store";

export default function App() {
  const loading = useStore((s) => s.loading);
  const bootError = useStore((s) => s.bootError);
  const boot = useStore((s) => s.boot);

  useEffect(() => {
    void boot();
    // 提前拉起 shiki（要下载语法包），等用户点开第一篇文档时通常已就绪
    void initHighlighter().catch(() => {});

    // 没有文件监听：窗口重新获焦时刷新当前工程，就是「外面改了东西」的信号
    const focusOff = watchWindowFocus();
    const themeOff = watchSystemTheme();
    const openedOff = watchOpenedFiles();
    const menuOff = watchMenu();

    return () => {
      menuOff();
      openedOff();
      themeOff();
      focusOff();
    };
  }, [boot]);

  // 全局快捷键。注册在 window 上而不是某个组件里，
  // 保证焦点在任何输入框时（⌘K、页内查找）也能唤起。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useStore.getState();
      // ⌃Tab / ⌃⇧Tab 切标签：浏览器与编辑器的共同习惯。先于 mod 判断，macOS 上 ⌃ 不算 mod
      if (e.ctrlKey && e.key === "Tab") {
        e.preventDefault();
        s.cycleTab(e.shiftKey ? -1 : 1);
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === "k") {
        e.preventDefault();
        s.setPaletteOpen(!s.paletteOpen);
        return;
      }
      if (e.key === ",") {
        // ⌘, 是 macOS 的「偏好设置」惯例
        e.preventDefault();
        s.openSettings();
        return;
      }
      // ⌥⌘B 收起 / 展开右侧目录（VS Code 的副侧栏也是它）。按 code 判断：
      // macOS 上按住 ⌥ 后 key 会变成 ∫。必须先于 ⌘B 判断
      if (e.altKey && e.code === "KeyB") {
        e.preventDefault();
        s.toggleToc();
        return;
      }
      if (key === "b" && !e.shiftKey) {
        e.preventDefault();
        s.toggleSidebar();
        return;
      }
      if (key === "o" && !e.shiftKey) {
        // 工程切换器。「打开」的语义：换一个工程来读
        e.preventDefault();
        s.setSwitcherOpen(!s.switcherOpen);
        return;
      }
      if (e.key === "." && !e.shiftKey) {
        // 专注阅读：只留标签栏和正文
        e.preventDefault();
        s.toggleFocusMode();
        return;
      }
      // ⌘= / ⌘- / ⌘0 缩放正文字号：浏览器与阅读软件的共同习惯。
      // ⌘+ 实际是 ⇧⌘=，key 会变成 +；小键盘的加减也认
      if (e.key === "=" || e.key === "+" || e.code === "NumpadAdd") {
        e.preventDefault();
        s.zoomFont(1);
        return;
      }
      if (e.key === "-" || e.key === "_" || e.code === "NumpadSubtract") {
        e.preventDefault();
        s.zoomFont(-1);
        return;
      }
      if (e.key === "0" && !e.shiftKey) {
        e.preventDefault();
        s.zoomFont(0);
        return;
      }
      if (e.shiftKey && (e.code === "BracketLeft" || e.code === "BracketRight")) {
        // ⌘⇧[ / ⌘⇧] 是 macOS 切标签的惯例。按 code 判断：按住 ⇧ 后 key 变成了 { }
        e.preventDefault();
        s.cycleTab(e.code === "BracketLeft" ? -1 : 1);
      } else if (!e.shiftKey && /^[1-9]$/.test(e.key)) {
        e.preventDefault();
        s.activateTabAt(Number(e.key) - 1);
      } else if (key === "w" && !e.shiftKey) {
        // macOS 的 ⌘W 被菜单先消费，走 watchMenu；这里只接其他平台的 Ctrl+W，免得关两次
        if (document.documentElement.dataset.platform !== "macos") {
          e.preventDefault();
          closeActiveTab();
        }
      } else if (key === "f") {
        // 页内查找。有正文时才接管，否则让它落空
        if (s.activeKey) {
          e.preventDefault();
          s.setFindOpen(true);
        }
      } else if (key === "e") {
        e.preventDefault();
        s.openInEditor();
      } else if (key === "p" && !e.shiftKey) {
        // 导出 PDF。没有正文时也吞掉：Windows 上 WebView2 自己会把 Ctrl+P 当成打印预览弹出来
        e.preventDefault();
        if (s.activeKey) void s.exportPdf();
      } else if (key === "m" && e.shiftKey) {
        // 右侧面板在目录与标注之间切换
        e.preventDefault();
        s.setSidePanel(s.sidePanel === "marks" ? "toc" : "marks");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (loading) return <div className="empty-hint">{tr("Loading…")}</div>;
  if (bootError) {
    return (
      <div className="empty-hint">
        <div>{tr("Could not read the configuration")}</div>
        <div style={{ fontSize: 12, fontFamily: "var(--font-mono)" }}>{bootError}</div>
      </div>
    );
  }
  return (
    <div className="app">
      <TitleBar />
      <div className="app-body">
        <ThreeColumn />
      </div>
      <SpaceManager />
      <SettingsModal />
      <CommandPalette />
      <ProjectSwitcherPopover />
      <MermaidViewer />
      <Toast />
    </div>
  );
}
