/**
 * 正文区的记忆视图：当前标签是记忆标签时代替 ContentPane 的文档正文。
 *
 * Readout 不改记忆文件：修改交给编辑器（⌘E 或右上角按钮）。
 */
import { tr } from "../i18n";
import { useEffect, useState } from "react";
import { Copy, FolderSearch, PencilLine } from "lucide-react";
import { ICON_LG } from "../ui/iconSize";

import { api, errText } from "../api";
import { absTime, relTime } from "../lib/format";
import { Renderer } from "../markdown/Renderer";
import { ExportPdfButton } from "../panes/ContentPane";
import { activeTabOf, useStore } from "../store";
import type { MemoryDoc } from "../types";
import { AGENT_BADGE, AGENT_LABEL, kindOf } from "./labels";

import "./memory.css";
import { kbd, FILE_MANAGER } from "../lib/keys";

export function MemoryPane() {
  const projectId = useStore((s) => activeTabOf(s)?.projectId ?? null);
  const key = useStore((s) => activeTabOf(s)?.rel ?? null);
  if (!projectId || !key) return null;
  return <MemoryDocView projectId={projectId} memKey={key} />;
}

function MemoryDocView({ projectId, memKey }: { projectId: string; memKey: string }) {
  // 标签所属工程与栏 2 不一致时（刚切过去还在扫）拿不到条目，只缺标题与类型，正文照读
  const item = useStore((s) => (s.memory?.projectId === projectId ? s.memory.items.find((i) => i.key === memKey) : null)) ?? null;
  const checkedAt = useStore((s) => (s.memory?.projectId === projectId ? s.memory.checkedAt : 0));
  const projectName = useStore((s) => s.config?.projects.find((p) => p.id === projectId)?.name ?? "");
  const fontSize = useStore((s) => s.config?.settings.fontSize ?? 15);
  const contentWidth = useStore((s) => s.config?.settings.contentWidth ?? 860);
  const setTabTitle = useStore((s) => s.setTabTitle);
  const activeKey = useStore((s) => s.activeKey);
  const notify = useStore((s) => s.notify);
  const exportPdf = useStore((s) => s.exportPdf);
  const exporting = useStore((s) => s.exporting);

  const [doc, setDoc] = useState<MemoryDoc | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 列表重扫（获焦、切回记忆）后重读，内容可能已被 agent 改过
  useEffect(() => {
    let alive = true;
    setError(null);
    api
      .memoryRead(projectId, memKey)
      .then((d) => alive && setDoc(d))
      .catch((e) => alive && setError(errText(e)));
    return () => {
      alive = false;
    };
  }, [projectId, memKey, checkedAt]);

  // 标签名以扫描到的标题为准（从链接打开时手里只有文件名）
  useEffect(() => {
    if (item?.title && activeKey) setTabTitle(activeKey, item.title);
  }, [item?.title, activeKey, setTabTitle]);

  if (error) return <div className="cp-error"><div>{error}</div></div>;
  if (!doc || doc.key !== memKey) return <div className="empty-hint">{tr("Reading…")}</div>;

  const k = item ? kindOf(item.kind) : null;
  const run = (job: Promise<unknown>, ok?: string) =>
    void job.then(() => ok && notify(ok)).catch((e) => notify(errText(e)));

  return (
    <div className="mp-col">
      <div className="mp-bar">
        <span className="mp-bar-crumb">
          {tr("{0} / Memory{1}", projectName, item?.workdir ? ` / ${item.workdir}` : "")}
        </span>
        <button className="cp-tool-btn" title={kbd(tr("Open in editor (⌘E)"))} onClick={() => run(api.memoryOpenInEditor(projectId, memKey))}>
          <PencilLine size={ICON_LG} />
        </button>
        <button className="cp-tool-btn" title={tr("Show in {0}", FILE_MANAGER)} onClick={() => run(api.memoryReveal(projectId, memKey))}>
          <FolderSearch size={ICON_LG} />
        </button>
        <button className="cp-tool-btn" title={tr("Copy file path")} onClick={() => run(api.memoryCopyPath(projectId, memKey), tr("Path copied"))}>
          <Copy size={ICON_LG} />
        </button>
        <ExportPdfButton busy={exporting} onClick={() => void exportPdf()} />
      </div>
      <div className="mp-scroll">
        <article className="mp-wrap" style={{ maxWidth: contentWidth }}>
          <h1 className="mp-h1">{item?.title ?? memKey.split("|").pop()}</h1>
          <div className="mp-meta">
            {k && <span className={`mc-kind ${k.cls}`}>{k.label}</span>}
            {item && (
              <span className="mp-agent">
                <i>{AGENT_BADGE[item.agent] ?? "?"}</i>
                {AGENT_LABEL[item.agent] ?? item.agent}
              </span>
            )}
            <span title={absTime(doc.mtime)}>{tr("Updated {0}", relTime(doc.mtime))}</span>
          </div>
          {item?.description && <p className="mp-desc">{item.description}</p>}
          <div className="markdown-body mp-md" style={{ "--content-font": `${fontSize}px` } as React.CSSProperties}>
            <Renderer text={doc.text} memory={{ projectId, key: memKey }} />
          </div>
        </article>
      </div>
    </div>
  );
}
