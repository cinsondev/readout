/**
 * 栏 2 的记忆模式：把工程的全部记忆按修改时间倒序平铺，底部是仓库里的说明文件。
 * 用户来这里只为翻一翻 agent 记了什么，不做变化追踪、过时检查这类需要理解额外概念的东西。
 *
 * 列表只负责挑；读在正文的记忆视图里（MemoryPane）。
 * 栏 2 头部（「文档 | 记忆」）与文档列表共用 panes/ListHeader。
 */
import { tr } from "../i18n";
import { useRef } from "react";
import { FileText, Settings2 } from "lucide-react";
import { ICON_MD, ICON_SM } from "../ui/iconSize";

import { absTime, relTimeShort } from "../lib/format";
import { HeadIcon, ListHeader } from "../panes/ListHeader";
import { activeTabOf, tabKey, useStore } from "../store";
import type { MemoryItem } from "../types";
import { AGENT_LABEL, kindOf } from "./labels";

import "./memory.css";

export function MemoryList() {
  const projectId = useStore((s) => s.currentProjectId);
  const memory = useStore((s) => s.memory);
  const loading = useStore((s) => s.memoryLoading);
  const error = useStore((s) => s.memoryError);
  const openMemory = useStore((s) => s.openMemory);
  const openDoc = useStore((s) => s.openDoc);
  const openSettings = useStore((s) => s.openSettings);
  const activeDoc = useStore((s) => s.activeKey);
  const activeKey = useStore((s) => {
    const t = activeTabOf(s);
    return t?.memory && t.projectId === s.currentProjectId ? t.rel : null;
  });
  const bodyRef = useRef<HTMLDivElement>(null);
  const items = memory?.items ?? [];
  const instructions = memory?.instructions ?? [];

  function onNavKey(e: React.KeyboardEvent) {
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || !projectId || items.length === 0) return;
    e.preventDefault();
    const i = items.findIndex((x) => x.key === activeKey);
    const next = e.key === "ArrowDown" ? Math.min(i + 1, items.length - 1) : Math.max(i < 0 ? 0 : i - 1, 0);
    openMemory(projectId, items[next].key, { title: items[next].title });
    requestAnimationFrame(() => bodyRef.current?.querySelector(".mc-card.active")?.scrollIntoView({ block: "nearest" }));
  }

  if (!projectId) return <div className="empty-hint">{tr("Select a project on the left")}</div>;

  // 挂的是父目录、记忆来自多个子目录时，卡片上标出来自哪个子目录
  const multi = (memory?.sources.length ?? 0) > 1;
  const empty = memory && memory.items.length === 0 && memory.instructions.length === 0;

  let body: React.ReactNode;
  if (error) body = <div className="dl-error">{error}</div>;
  else if (!memory) body = <div className="empty-hint">{loading ? tr("Reading memories…") : ""}</div>;
  else if (empty) {
    body = (
      <div className="empty-hint">
        {tr("This project has no agent memory yet")}
        {memory.claudeHome && <span className="mc-empty-where">{tr("Nothing found in {0}", memory.claudeHome.dir)}</span>}
        <button className="btn" onClick={openSettings}>
          <Settings2 size={ICON_MD} />
          {tr("Memory source settings")}
        </button>
      </div>
    );
  } else {
    body = (
      <>
        {items.map((i) => (
          <Card
            key={i.key}
            item={i}
            active={i.key === activeKey}
            showWorkdir={multi}
            onPick={(pin) => openMemory(projectId, i.key, { pin, title: i.title })}
          />
        ))}
        {instructions.length > 0 && <div className="mc-cap">{tr("Instruction files")}</div>}
        {instructions.map((ins) => (
          <button
            key={ins.rel}
            className={`mc-row${activeDoc === tabKey(projectId, ins.aliasOf ?? ins.rel) ? " active" : ""}`}
            onClick={(e) => openDoc(projectId, ins.aliasOf ?? ins.rel, { pin: e.metaKey || e.ctrlKey })}
            title={ins.aliasOf ? tr("{0} is a symlink to {1}", ins.rel, ins.aliasOf) : ins.rel}
          >
            <FileText size={ICON_SM} className="mc-row-ic" />
            <span className="mc-row-t">{ins.rel}</span>
            <span className="mc-row-n">
              {ins.aliasOf ? `→ ${ins.aliasOf}` : ins.agents.map((a) => AGENT_LABEL[a] ?? a).join(" / ")}
            </span>
          </button>
        ))}
      </>
    );
  }

  return (
    <div className="pane">
      <ListHeader
        busy={loading && !!memory}
        tools={
          // 原先底栏悬停才看得到记忆从哪几个目录读的，底栏去掉后放到这个按钮的提示里
          <HeadIcon
            title={[tr("Memory source settings"), ...(memory?.sources.map((x) => x.dir) ?? [])].join("\n")}
            onClick={openSettings}
          >
            <Settings2 size={ICON_MD} />
          </HeadIcon>
        }
      />
      <div className="dl-body" ref={bodyRef} tabIndex={0} onKeyDown={onNavKey}>
        {body}
      </div>
    </div>
  );
}

function Card({
  item: i,
  active,
  showWorkdir,
  onPick,
}: {
  item: MemoryItem;
  active: boolean;
  showWorkdir: boolean;
  onPick: (pin: boolean) => void;
}) {
  const wd = showWorkdir ? i.workdir || tr("Root") : "";
  const k = kindOf(i.kind);
  return (
    <button
      className={`mc-card${active ? " active" : ""}`}
      onClick={(e) => onPick(e.metaKey || e.ctrlKey)}
      onDoubleClick={() => onPick(true)}
      title={i.workdir ? `${i.workdir} · ${i.file}` : i.file}
    >
      <span className="mc-r1">
        <span className={`mc-kind ${k.cls}`}>{k.label}</span>
        <span className="mc-title">{i.title}</span>
        <span className="mc-time" title={absTime(i.mtime)}>{relTimeShort(i.mtime)}</span>
      </span>
      {(i.description || wd) && (
        <span className="mc-desc">
          {wd && <span className="mc-wd">{wd}</span>}
          {i.description}
        </span>
      )}
    </button>
  );
}
