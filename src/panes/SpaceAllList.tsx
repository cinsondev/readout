/**
 * 栏 2 的「全部工程」：当前空间所有工程的文档合在一起，按修改时间倒序。
 * 「最近改了什么」本来就跨工程，停在这里很多时候不必先切工程。
 *
 * 只有平铺，没有树：几棵树并排没有意义，按工程分组又回到了「先挑工程」。
 * 每行第二行以所属工程开头（颜色点 + 名字），打开仍走 openDoc，切到别的工程的文档时栏 1 跟过去。
 *
 * 条目可能上千：只渲染前一批，滚到底再续上一批。行本身是 memo 的、只订阅自己那一个布尔，
 * 切标签时整张表不会逐行重算。
 */
import { tr } from "../i18n";
import { useEffect, useMemo, useRef, useState } from "react";

import { tabKey, useStore } from "../store";
import type { DocMeta, Project } from "../types";
import { clashingTitles, DocRow, duplicateTitles } from "./DocRow";
import { ListHeader } from "./ListHeader";

import "./DocListPane.css";

/** 每批渲染的条数。几百行的 DOM 一次挂上去没有感觉，上千行时首屏会顿一下 */
const PAGE = 300;

interface Entry {
  key: string;
  project: Project;
  doc: DocMeta;
}

export function SpaceAllList() {
  const spaceId = useStore((s) => s.currentSpaceId);
  // 订阅 projects 数组本身（引用只在工程增删改时变），别订阅整个 config：
  // uiState 的去抖落盘也会换 config，那会让上千行的合并结果白算一遍
  const allProjects = useStore((s) => s.config?.projects);
  const scans = useStore((s) => s.spaceScans);
  const scanning = useStore((s) => s.spaceScanning);
  const activeKey = useStore((s) => s.activeKey);
  const openDoc = useStore((s) => s.openDoc);
  const bodyRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(PAGE);

  const projects = useMemo(
    () => (allProjects ?? []).filter((p) => p.spaceId === spaceId),
    [allProjects, spaceId],
  );

  // 空间里的工程变了（新挂载、从别的空间移进来）就重拉一遍：否则要等下次获焦才出现。
  // 按 id 串比较而不是数组引用：改名、换颜色也会换引用，那不需要重扫。首次挂载不拉 —— 进入视图时 store 已经拉过
  const loadSpaceScans = useStore((s) => s.loadSpaceScans);
  const idKey = projects.map((p) => p.id).join("|");
  // 换空间不算：selectSpace / 切标签换空间时 store 自己会拉，这里再拉就是两遍
  const last = useRef({ spaceId, idKey });
  useEffect(() => {
    const prev = last.current;
    last.current = { spaceId, idKey };
    if (prev.spaceId === spaceId && prev.idKey !== idKey) void loadSpaceScans();
  }, [spaceId, idKey, loadSpaceScans]);

  const all = useMemo<Entry[]>(() => {
    const out: Entry[] = [];
    // 按配置里的工程顺序收集，mtime 相同时稳定排序会保留这个顺序
    for (const p of projects) {
      const sc = scans[p.id];
      if (!sc) continue;
      for (const d of sc.flat) out.push({ key: tabKey(p.id, d.rel), project: p, doc: d });
    }
    out.sort((a, b) => b.doc.mtime - a.doc.mtime);
    return out;
  }, [projects, scans]);

  // 换了空间才回到第一批；获焦重扫换了 all 不重置，否则滚到深处的人会被弹回顶部
  useEffect(() => setLimit(PAGE), [spaceId]);

  // 哨兵进入视野就续一批。不用 scroll 事件算距离：IntersectionObserver 不占主线程
  const hasMore = all.length > limit;
  useEffect(() => {
    const el = moreRef.current;
    const root = bodyRef.current;
    if (!hasMore || !el || !root) return;
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((x) => x.isIntersecting)) setLimit((l) => l + PAGE);
      },
      { root, rootMargin: "200px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, limit]);

  /** ↑↓ 选上一篇 / 下一篇并直接打开，与工程清单一致；走到批次之外先把批次放大 */
  function onNavKey(e: React.KeyboardEvent) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    if (all.length === 0) return;
    e.preventDefault();
    const i = activeKey ? all.findIndex((x) => x.key === activeKey) : -1;
    const next =
      e.key === "ArrowDown" ? Math.min(i + 1, all.length - 1) : Math.max(i < 0 ? 0 : i - 1, 0);
    const it = all[next];
    if (!it || it.key === activeKey) return;
    if (next >= limit) setLimit(next + PAGE);
    openDoc(it.project.id, it.doc.rel, { title: it.doc.title });
    requestAnimationFrame(() =>
      bodyRef.current
        ?.querySelector<HTMLElement>(".dl-file.active")
        ?.scrollIntoView({ block: "nearest" }),
    );
  }

  const loaded = Object.keys(scans).length > 0;
  const clash = useMemo(() => clashingTitles(all.map((e) => e.doc.title)), [all]);
  const dup = useMemo(() => duplicateTitles(all.map((e) => e.doc.title)), [all]);

  let body: React.ReactNode;
  if (projects.length === 0) {
    body = <div className="empty-hint">{tr("This space has no projects yet. Add a documentation folder from the left column")}</div>;
  } else if (!loaded && scanning) {
    body = <div className="empty-hint">{tr("Scanning {0} {0|project|projects}…", projects.length)}</div>;
  } else if (all.length === 0) {
    body = <div className="empty-hint">{scanning ? tr("Scanning…") : tr("No Markdown documents in this space")}</div>;
  } else {
    body = (
      <>
        {all.slice(0, limit).map((e) => (
          <DocRow
            key={e.key}
            pid={e.project.id}
            doc={e.doc}
            depth={0}
            twoLine
            project={e.project}
            mid={clash.has(e.doc.title)}
            dup={dup.has(e.doc.title)}
          />
        ))}
        {hasMore && (
          <div className="dl-more" ref={moreRef}>
            {tr("Showing {0} / {1}, scroll for more", limit, all.length)}
          </div>
        )}
      </>
    );
  }

  return (
    <div className="pane">
      <ListHeader
        busy={scanning && loaded}
      />
      <div className="dl-body" ref={bodyRef} tabIndex={0} onKeyDown={onNavKey}>
        {body}
      </div>
    </div>
  );
}
