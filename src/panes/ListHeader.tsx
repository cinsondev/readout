/**
 * 栏 2 的头部：一行放下「文档 | 记忆」与右侧的小控件。
 *
 * 之前是两行（分段器一整行 + 视图切换 / 过滤一行），占掉 110px 左右，
 * 而栏 2 的价值全在列表本身能看到几条。
 *
 * 曾有过一个收成图标的标题过滤框（⇧⌘F），已删除：⌘K 已经能搜标题、正文与记忆，
 * 而且默认就限在当前空间，栏 2 再放一个只看标题的过滤是两处入口做同一件事。
 *
 * 停在「全部工程」时「记忆」置灰而不是点了就退回单个工程：记忆按工程算，
 * 之前点它会悄悄退出「全部工程」，再点「文档」却回不去，看上去像一对标签，实际一去不回。
 * 用 aria-disabled 而不是 disabled：后者在 WebKit 里不出悬停提示，用户不知道为什么点不动。
 */
import { tr } from "../i18n";
import { useDelayedFlag } from "../lib/useDelayedFlag";
import { useStore } from "../store";

import "./ListHeader.css";
import { kbd } from "../lib/keys";

export function ListHeader({
  tools,
  busy,
}: {
  /** 右侧的控件（树 / 平铺、记忆来源设置） */
  tools?: React.ReactNode;
  /** 后台刷新中：只给一个很轻的点，不挡任何东西 */
  busy?: boolean;
}) {
  // 在这里统一延迟，三个调用方（文档 / 记忆 / 全部工程）照实传就行：
  // 获焦重扫多半转瞬即完，圆点一闪而过只会让人以为出了什么事
  const slow = useDelayedFlag(!!busy);
  const view = useStore((s) => s.listView);
  const setView = useStore((s) => s.setListView);
  // 只在文档模式下置灰：从标签切到记忆时栏 2 可能还挂着「全部工程」，那时「记忆」是当前页，不该灰
  const memoryOff = useStore((s) => s.spaceAll) && view === "docs";

  return (
    <div className="dl-head lh">
      <div className="lh-tabs" role="tablist">
        <button
          role="tab"
          aria-selected={view === "docs"}
          className={view === "docs" ? "on" : ""}
          onClick={() => setView("docs")}
        >
          {tr("Documents")}
        </button>
        <button
          role="tab"
          aria-selected={view === "memory"}
          aria-disabled={memoryOff || undefined}
          className={view === "memory" ? "on" : ""}
          title={memoryOff ? kbd(tr("Memory belongs to a project. Pick a project in the switcher first (⌘O)")) : undefined}
          onClick={() => !memoryOff && setView("memory")}
        >
          {tr("Memory")}
        </button>
      </div>
      {slow && <i className="lh-busy" title={tr("Refreshing")} />}
      <div className="lh-tools">{tools}</div>
    </div>
  );
}

/** 头部右侧的小图标按钮（树 / 平铺这类），给调用方统一外观。 */
export function HeadIcon({
  on,
  title,
  onClick,
  children,
}: {
  on?: boolean;
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button className={`lh-icon${on ? " on" : ""}`} title={title} aria-pressed={on} onClick={onClick}>
      {children}
    </button>
  );
}
