/**
 * 栏 2：文档列表。树 / 平铺两个视图共用同一份扫描结果，切换不发 IPC。
 *
 * 单击开预览标签（↑↓ 连着扫也只占一个标签），双击 / ⌘+单击 / 中键开固定标签。
 * 栏 2 停在「全部工程」（spaceAll）时整块换成 SpaceAllList。
 *
 * 篇数不在这里显示：底栏统一给，栏 2 不再单独占一条底栏。
 */
import { tr } from "../i18n";
import { useMemo, useRef } from "react";
import { ChevronRight, Clock, Folder, FolderOpen, FolderTree } from "lucide-react";
import { ICON_MD } from "../ui/iconSize";

import { activeTabOf, projectsOf, useStore } from "../store";
import type { DirNode } from "../types";
import { clashingTitles, DocRow, duplicateTitles } from "./DocRow";
import { HeadIcon, ListHeader } from "./ListHeader";
import { SpaceAllList } from "./SpaceAllList";

import "./DocListPane.css";

export function DocListPane() {
  const spaceAll = useStore((s) => s.spaceAll);
  return spaceAll ? <SpaceAllList /> : <ProjectDocList />;
}

function ProjectDocList() {
  const projectId = useStore((s) => s.currentProjectId);
  const spaceEmpty = useStore((s) => projectsOf(s.config, s.currentSpaceId).length === 0);
  const scan = useStore((s) => s.scan);
  const scanning = useStore((s) => s.scanning);
  const scanError = useStore((s) => s.scanError);
  const mode = useStore(
    (s) =>
      (s.currentProjectId ? s.config?.uiState.listModeByProject[s.currentProjectId] : undefined) ??
      s.config?.settings.defaultListMode ??
      "tree",
  );
  const setListMode = useStore((s) => s.setListMode);
  const expanded = useStore((s) => s.expanded);
  // 当前标签在这个工程里才算「选中」；它可能是别的工程的，或是临时查看
  const currentRel = useStore((s) => {
    const t = activeTabOf(s);
    return t && !t.memory && t.projectId === s.currentProjectId ? t.rel : null;
  });
  const selectDoc = useStore((s) => s.selectDoc);
  const bodyRef = useRef<HTMLDivElement>(null);

  // 按整个工程算一次：树是平铺的另一种排法，撞车与否不随视图变
  const clash = useMemo(() => clashingTitles(scan?.flat.map((d) => d.title) ?? []), [scan]);
  const dup = useMemo(() => duplicateTitles(scan?.flat.map((d) => d.title) ?? []), [scan]);

  /** 此刻肉眼可见的文件顺序，↑↓ 按它走。树视图只算展开了的目录。 */
  const visible = useMemo<string[]>(() => {
    if (!scan) return [];
    if (mode === "flat") return scan.flat.map((d) => d.rel);
    const out: string[] = [];
    const walk = (n: DirNode) => {
      for (const d of n.dirs) if (expanded.has(d.rel)) walk(d);
      for (const f of n.files) out.push(f.rel);
    };
    walk(scan.tree);
    return out;
  }, [scan, mode, expanded]);

  /** ↑↓ 选上一篇 / 下一篇并直接打开，像邮件客户端那样不用再按 Enter。 */
  function onNavKey(e: React.KeyboardEvent) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    if (visible.length === 0) return;
    e.preventDefault();
    const i = currentRel ? visible.indexOf(currentRel) : -1;
    const next =
      e.key === "ArrowDown"
        ? Math.min(i + 1, visible.length - 1)
        : Math.max(i < 0 ? 0 : i - 1, 0);
    const rel = visible[next];
    if (rel && rel !== currentRel) {
      selectDoc(rel);
      requestAnimationFrame(() =>
        bodyRef.current
          ?.querySelector<HTMLElement>(".dl-file.active")
          ?.scrollIntoView({ block: "nearest" }),
      );
    }
  }

  // 空间是空的是常态（刚建完空间就会走到这），别让用户对着「选择一个工程」发呆
  if (!projectId) {
    return (
      <div className="empty-hint">
        {spaceEmpty ? tr("This space has no projects yet. Add a documentation folder from the left column") : tr("Select a project on the left")}
      </div>
    );
  }

  return (
    <div className="pane">
      <ListHeader
        busy={scanning && !!scan}
        tools={
          <>
            <HeadIcon on={mode === "tree"} title={tr("By folder")} onClick={() => setListMode(projectId, "tree")}>
              <FolderTree size={ICON_MD} />
            </HeadIcon>
            <HeadIcon on={mode === "flat"} title={tr("By last modified")} onClick={() => setListMode(projectId, "flat")}>
              <Clock size={ICON_MD} />
            </HeadIcon>
          </>
        }
      />

      <div className="dl-body" ref={bodyRef} tabIndex={0} onKeyDown={onNavKey}>
        {scanError ? (
          <div className="dl-error">{scanError}</div>
        ) : scanning && !scan ? (
          <div className="empty-hint">{tr("Scanning…")}</div>
        ) : !scan || scan.flat.length === 0 ? (
          <div className="empty-hint">{tr("No Markdown documents in this folder")}</div>
        ) : mode === "flat" ? (
          scan.flat.map((d) => <DocRow key={d.rel} pid={projectId} doc={d} depth={0} twoLine mid={clash.has(d.title)} dup={dup.has(d.title)} />)
        ) : (
          <TreeLevel pid={projectId} node={scan.tree} depth={0} clash={clash} />
        )}
      </div>
    </div>
  );
}

/** 树的一层：先目录后文件。根节点自身不渲染，只渲染它的孩子。 */
interface TreeProps {
  pid: string;
  node: DirNode;
  depth: number;
  clash: Set<string>;
}

function TreeLevel({ pid, node, depth, clash }: TreeProps) {
  return (
    <>
      {node.dirs.map((d) => (
        <TreeDir key={d.rel} pid={pid} node={d} depth={depth} clash={clash} />
      ))}
      {node.files.map((f) => (
        <DocRow key={f.rel} pid={pid} doc={f} depth={depth} mid={clash.has(f.title)} />
      ))}
    </>
  );
}

function TreeDir({ pid, node, depth, clash }: TreeProps) {
  const open = useStore((s) => s.expanded.has(node.rel));
  const toggleDir = useStore((s) => s.toggleDir);
  const count = useMemo(() => countFiles(node), [node]);

  return (
    <>
      <button
        className="dl-dir"
        style={{ paddingLeft: 10 + depth * 13 }}
        onClick={() => toggleDir(node.rel)}
      >
        <ChevronRight size={ICON_MD} className={`dl-caret${open ? " open" : ""}`} />
        {open ? <FolderOpen size={ICON_MD} /> : <Folder size={ICON_MD} />}
        <span className="dl-dir-name">{node.name}</span>
        <span className="dl-dir-count">{count}</span>
      </button>
      {open && <TreeLevel pid={pid} node={node} depth={depth + 1} clash={clash} />}
    </>
  );
}

function countFiles(n: DirNode): number {
  return n.files.length + n.dirs.reduce((s, d) => s + countFiles(d), 0);
}
