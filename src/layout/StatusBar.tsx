/**
 * 底栏 —— 贯穿整个窗口宽度的一条，把原来散在三栏底部的小状态行收成一处。
 *
 * 左段是栏 2 当前列表的计数（N 篇 / N 条记忆）。原来它挂在栏 2 自己的底部，
 * 与栏 1 签名行、正文底栏并排成三截高度一致却互不相干的小条，视觉上很碎；
 * 合进一条之后每栏的内容都能贴到底。侧栏收起 / 专注模式时看不到那个列表，计数也就不显示。
 *
 * 其后是当前文档的工程内路径。挂载根不再显示：根对所有文档都一样，真正区分文档的是工程内那段；
 * 前面淡淡挂一个工程名，因为工程列表默认不常驻了，光看路径分不出是哪个工程的 `README.md`。
 * 完整绝对路径放在悬停提示里，单击复制它 —— 与正文工具栏「复制路径」是同一个命令，
 * 绝对路径由 Rust 拼、直接进剪贴板，前端只交 `projectId + rel`。
 *
 * 右段是主题切换与设置入口。编辑器 / 访达 / 刷新在正文右上角的悬浮工具栏。
 */
import { tr } from "../i18n";
import { Moon, Settings, Sun, SunMoon } from "lucide-react";
import { ICON_LG } from "../ui/iconSize";

import { api, errText } from "../api";
import { useDelayedFlag } from "../lib/useDelayedFlag";
import { nativeRel, sepOf } from "../lib/path";
import { activeTabOf, useStore } from "../store";
import type { ThemeMode } from "../types";

import "./StatusBar.css";
import { kbd } from "../lib/keys";

const THEME_ORDER: ThemeMode[] = ["system", "light", "dark"];
const THEME_LABEL: Record<ThemeMode, string> = {
  system: tr("System"),
  light: tr("Light"),
  dark: tr("Dark"),
};

/** 栏 2 列表的计数。只订阅数字和布尔值，避免 selector 返回新对象 */
function ListCount() {
  const hidden = useStore((s) => s.sidebarCollapsed || s.focusMode);
  const listView = useStore((s) => s.listView);
  const spaceAll = useStore((s) => s.spaceAll);
  const projectId = useStore((s) => s.currentProjectId);

  const docCount = useStore((s) => s.scan?.flat.length ?? null);
  const scanning = useStore((s) => s.scanning);
  // 「全部工程」的各工程结果是陆续到的，求和得到的是「已扫到的」篇数，扫描中会继续涨
  const allCount = useStore((s) => {
    const scans = Object.values(s.spaceScans);
    return scans.length ? scans.reduce((n, r) => n + r.flat.length, 0) : null;
  });
  const spaceScanning = useStore((s) => s.spaceScanning);
  // 记忆扫描结果可能还停在上一个工程（切工程时会清空，但防一手），对不上就不报数
  const memCount = useStore((s) =>
    s.memory && s.memory.projectId === s.currentProjectId ? s.memory.items.length : null,
  );
  const memLoading = useStore((s) => s.memoryLoading);

  let text: string | null;
  let busy: boolean;
  if (listView === "memory") {
    text = memCount === null ? null : tr("{0} {0|memory|memories}", memCount);
    busy = memLoading;
  } else if (spaceAll) {
    text = allCount === null ? tr("All projects") : tr("All projects · {0} {0|document|documents}", allCount);
    busy = spaceScanning;
  } else {
    text = docCount === null ? null : tr("{0} {0|document|documents}", docCount);
    busy = scanning;
  }
  // 首次扫描还没有任何结果时才说「扫描中」，而且同样要慢过一阵才说，免得一闪而过
  const slow = useDelayedFlag(busy && text === null);

  if (hidden || !projectId) return null;
  if (text === null && !slow) return null;

  // 有上一次的结果就一直显示它，不再拼「· 刷新中」：那几个字一出一收会把后面的路径推来推去，
  // 每次切回窗口底栏都跳一下。忙不忙只由栏 2 头部那个圆点说
  return <span className="sb-count">{text ?? tr("Scanning")}</span>;
}

export function StatusBar() {
  const projectId = useStore((s) => activeTabOf(s)?.projectId ?? null);
  const rel = useStore((s) => activeTabOf(s)?.rel ?? null);
  // 临时查看的文档没有工程，根就是它所在的目录
  const root = useStore((s) => {
    const t = activeTabOf(s);
    if (!t) return null;
    return t.externalDir ?? s.config?.projects.find((p) => p.id === t.projectId)?.path ?? null;
  });
  const projectName = useStore((s) => {
    const t = activeTabOf(s);
    if (!t || t.externalDir) return null;
    return s.config?.projects.find((p) => p.id === t.projectId)?.name ?? null;
  });
  const theme = useStore((s) => s.config?.settings.theme ?? "system");
  const setTheme = useStore((s) => s.setTheme);
  const openSettings = useStore((s) => s.openSettings);
  const notify = useStore((s) => s.notify);

  // 记忆标签的 rel 是记忆 key，不是路径：底栏不显示路径（正文顶栏有复制路径按钮）
  const isMemory = useStore((s) => activeTabOf(s)?.memory ?? false);
  const hasDoc = !!projectId && !!rel && !isMemory && !!root;
  const nextTheme = THEME_ORDER[(THEME_ORDER.indexOf(theme) + 1) % THEME_ORDER.length];
  const ThemeIcon = theme === "light" ? Sun : theme === "dark" ? Moon : SunMoon;
  const sep = root ? sepOf(root) : "/";
  // 挂在盘符根（`C:\`）或 `/` 上时根自己就以分隔符结尾，再补一个就成了 `C:\\a.md`
  const joint = root && !root.endsWith(sep) ? sep : "";
  const relShown = root && rel ? nativeRel(root, rel) : "";
  const full = `${root ?? ""}${joint}${relShown}`;

  async function copyPath() {
    if (!projectId || !rel) return;
    try {
      // 与正文工具栏同一个命令：绝对路径在 Rust 侧算出并写进剪贴板，不经前端拼
      await api.copyAbsPath(projectId, rel);
      notify(tr("Path copied"));
    } catch (e) {
      notify(errText(e));
    }
  }

  return (
    <footer className="statusbar">
      <div className="sb-lead">
        <ListCount />
        {hasDoc && (
          <button className="sb-path" title={tr("{0}\nClick to copy the full path", full)} onClick={() => void copyPath()}>
            {projectName && (
              <span className="sb-proj">
                {projectName}
                <span className="sb-proj-sep">/</span>
              </span>
            )}
            {/* 临时查看的标签没有工程名可挂（正文横幅已说明来源），这里只剩文件名 */}
            <span className="sb-rel">{relShown}</span>
          </button>
        )}
      </div>

      <div className="sb-actions">
        <button
          className="sb-btn"
          onClick={() => setTheme(nextTheme)}
          // 循环切换的按钮只说当前，用户点之前猜不到会落到哪一档；把下一步也写上
          title={tr("Theme: {0} · Click for {1}", THEME_LABEL[theme], THEME_LABEL[nextTheme])}
        >
          <ThemeIcon size={ICON_LG} />
        </button>
        <button className="sb-btn" onClick={openSettings} title={kbd(tr("Settings (⌘,)"))}>
          <Settings size={ICON_LG} />
        </button>
      </div>
    </footer>
  );
}
