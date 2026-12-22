/**
 * 没开标签时的正文区：一个安静的入口页，代替原来那一行「选择一篇文档开始阅读」。
 *
 * 只放「下一步最可能做的事」：接着读没读完的、看看最近改了什么，再加一行快捷键提示。
 * 不做统计、不放推荐 —— 正文区空着的时间很短，点一下就被文档替换掉，堆东西只会让人多扫一眼。
 *
 * 数据全是现成的：已读进度来自 readMemo（外部 Map，不在 store 里，故只在挂载与清单刷新时取一次，
 * 与栏 2 的圆点同一个取舍），最近修改来自栏 2 已经扫好的清单，这里不为它多发一次 IPC。
 */
import { tr } from "../i18n";
import { useMemo } from "react";
import { Plus } from "lucide-react";

import { errText } from "../api";
import { absTime, dirOf, listTime } from "../lib/format";
import { kbd } from "../lib/keys";
import { ICON_MD } from "../ui/iconSize";
import { readMemo } from "../lib/readState";
import { useStore } from "../store";
import type { DocMeta, Project } from "../types";

import "./Welcome.css";

/** 每节最多几条：多了就成了第二个栏 2 */
const LIMIT = 5;

interface Item {
  pid: string;
  rel: string;
  title: string;
  project: Project | undefined;
  /** 行尾的小字：最近修改给时间，继续阅读给进度 */
  aside: string;
  hint: string;
}

export function Welcome() {
  const spaceId = useStore((s) => s.currentSpaceId);
  const currentId = useStore((s) => s.currentProjectId);
  // 订阅 projects 数组本身而不是整个 config：uiState 的去抖落盘也会换 config 引用
  const allProjects = useStore((s) => s.config?.projects);
  const spaceAll = useStore((s) => s.spaceAll);
  const scan = useStore((s) => s.scan);
  const spaceScans = useStore((s) => s.spaceScans);
  const openDoc = useStore((s) => s.openDoc);
  const pickAndAdd = useStore((s) => s.pickAndAdd);
  const notify = useStore((s) => s.notify);

  const projects = useMemo(
    () => (allProjects ?? []).filter((p) => p.spaceId === spaceId),
    [allProjects, spaceId],
  );

  // 手里所有扫过的清单：给「继续阅读」查标题、剔掉已经删掉的文档
  const known = useMemo(() => {
    const m = new Map<string, Map<string, DocMeta>>();
    const add = (pid: string, flat: DocMeta[]) => m.set(pid, new Map(flat.map((d) => [d.rel, d])));
    for (const [pid, sc] of Object.entries(spaceScans)) add(pid, sc.flat);
    // 当前工程的 scan 比 spaceScans 新（切工程 / 获焦都强制重扫过），后写覆盖
    if (scan && currentId) add(currentId, scan.flat);
    return m;
  }, [scan, spaceScans, currentId]);

  const reading = useMemo<Item[]>(() => {
    const byId = new Map(projects.map((p) => [p.id, p]));
    return readMemo
      .inProgress(new Set(byId.keys()))
      .filter(({ pid, rel }) => {
        // 清单扫过却没有它：文件已删或改名，列出来点了只会报错
        const docs = known.get(pid);
        return !docs || docs.has(rel);
      })
      .sort((a, b) => b.state.updatedAt - a.state.updatedAt)
      .slice(0, LIMIT)
      .map(({ pid, rel, state }) => {
        const doc = known.get(pid)?.get(rel);
        // 那个工程还没扫过时手里没有标题，退到文件名，不为一个入口页去扫目录
        const title = doc?.title ?? fileTitle(rel);
        return {
          pid,
          rel,
          title,
          project: byId.get(pid),
          aside: `${state.percent}%`,
          hint: tr("{0}% read##row", state.percent),
        };
      });
  }, [projects, known]);

  const recent = useMemo<Item[]>(() => {
    const byId = new Map(projects.map((p) => [p.id, p]));
    let list: { pid: string; doc: DocMeta }[];
    if (spaceAll) {
      // 与 SpaceAllList 同一种合并：按配置里的工程顺序收集，再按 mtime 稳定排序
      list = [];
      for (const p of projects) {
        for (const d of spaceScans[p.id]?.flat ?? []) list.push({ pid: p.id, doc: d });
      }
      list.sort((a, b) => b.doc.mtime - a.doc.mtime);
    } else {
      list = currentId && scan ? scan.flat.map((d) => ({ pid: currentId, doc: d })) : [];
    }
    return list.slice(0, LIMIT).map(({ pid, doc }) => ({
      pid,
      rel: doc.rel,
      title: doc.title,
      project: byId.get(pid),
      aside: listTime(doc.mtime),
      hint: tr("Modified {0}", absTime(doc.mtime)),
    }));
  }, [projects, spaceAll, spaceScans, scan, currentId]);

  const open = (it: Item, pin: boolean) => openDoc(it.pid, it.rel, { pin, title: it.title });

  if (!allProjects) return <div className="wl" />;

  if (projects.length === 0) {
    return (
      <div className="wl">
        <div className="wl-col wl-empty">
          <p className="wl-lead">{tr("This space has no projects yet")}</p>
          <p className="wl-note">{tr("Pick a folder of Markdown documents to mount. Documents in its subfolders are listed too.")}</p>
          <button
            className="btn btn-primary wl-add"
            onClick={() => {
              if (spaceId) pickAndAdd(spaceId).catch((e) => notify(errText(e)));
            }}
          >
            <Plus size={ICON_MD} />
            {tr("Add project")}
          </button>
          <Keys />
        </div>
      </div>
    );
  }

  const row = (it: Item) => (
    <button
      key={`${it.pid}:${it.rel}`}
      className="wl-row"
      title={`${it.title}\n${it.project ? `${it.project.name} / ` : ""}${it.rel}\n${it.hint}`}
      // 与栏 2 一致：单击占预览位，⌘ + 单击 / 中键固定打开。
      // 双击固定在这里做不到 —— 第一下点完文档就开了，这一页随之卸载，第二下落在正文上
      onClick={(e) => open(it, e.metaKey || e.ctrlKey)}
      onMouseDown={(e) => e.button === 1 && e.preventDefault()}
      onAuxClick={(e) => e.button === 1 && open(it, true)}
    >
      <span className="wl-row-title">{it.title}</span>
      <span className="wl-row-aside">{it.aside}</span>
      <span className="wl-row-where">
        {/* 外层 rtl 只为把省略号放到左边、保住末尾那段目录；里面按原文方向排 */}
        <bdi dir="ltr">{where(it)}</bdi>
      </span>
    </button>
  );

  return (
    <div className="wl">
      <div className="wl-col">
        {reading.length === 0 && recent.length === 0 && (
          <p className="wl-lead">{tr("Pick a document on the left to start reading")}</p>
        )}
        {reading.length > 0 && (
          <section className="wl-sec">
            <h2 className="wl-h">{tr("Continue reading")}</h2>
            {reading.map(row)}
          </section>
        )}
        {recent.length > 0 && (
          <section className="wl-sec">
            <h2 className="wl-h">{tr("Recently modified")}</h2>
            {recent.map(row)}
          </section>
        )}
        <Keys />
      </div>
    </div>
  );
}

/** 第二行的位置：「工程 / 目录」，顶层文件只剩工程名 */
function where(it: Item): string {
  const dir = dirOf(it.rel);
  const name = it.project?.name ?? "";
  if (name && dir) return `${name} / ${dir}`;
  return name || dir;
}

/** 没扫过的工程里的文档只能拿文件名当标题，去掉扩展名少点噪音 */
function fileTitle(rel: string): string {
  return rel.slice(rel.lastIndexOf("/") + 1).replace(/\.(md|markdown|mdx)$/i, "");
}

/** 底部快捷键提示。写法按 macOS，过 kbd() 换成当前平台的 */
function Keys() {
  const keys: [string, string][] = [
    ["⌘K", tr("Search")],
    ["⌘O", tr("Switch project")],
    ["⌘B", tr("Sidebar")],
    ["⌘,", tr("Settings")],
  ];
  return (
    <div className="wl-keys">
      {keys.map(([k, label]) => (
        <span key={k} className="wl-key">
          <kbd>{kbd(k)}</kbd>
          {label}
        </span>
      ))}
    </div>
  );
}
