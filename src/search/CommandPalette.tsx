/**
 * ⌘K 全局搜索浮层。
 *
 * 交互约定：输入即搜（去抖 140ms）、↑↓ 选、Enter 打开、Esc 关。
 * 搜索请求带序号，晚到的旧响应直接丢弃 —— 中文输入法下按键很密，
 * 不做这件事会出现「结果闪回上一个词」。
 *
 * 范围默认是「当前空间」而不是全部：空间就是用户此刻的工作上下文，
 * 搜「部署」时不该被另一个空间里同名的文档淹掉。范围存在 store 里，
 * 关掉浮层再打开仍是上次的选择。
 *
 * 「标注」是第二种搜索对象：搜的是高亮原文与批注，而不是正文。它同时承担「回顾」——
 * 空查询时按时间倒序列出范围内全部标注，什么都不输就是「我最近标了什么」；
 * 输入即过滤。标注量级只有几十到几百条，列表一次拉下来在前端过滤，不走 Rust 搜索。
 *
 * 「记忆」是第三种：搜 agent 记忆的标题、描述与正文。
 * 记忆文件在工程目录之外、前端拿不到正文，所以与文档一样走 Rust，打开时进记忆视图。
 *
 * 「文档」搜索下，查询词命中工程名时在最前面加一组「工程」：工程列表默认不常驻了，
 * 想去某个工程又不记得 ⌘O 时，⌘K 是最先想到的入口。工程名只在 config 里，前端筛即可，不走 IPC；
 * 跨全部空间筛（名字本来就是用户记得的东西，不该被范围挡住），当前空间的排前面。
 * 工程组与文档结果共用一个 active 序号（工程在前），上下键在两组之间连续移动。
 */
import { tr } from "../i18n";
import { type ReactNode, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { CornerDownLeft, Search } from "lucide-react";
import { ICON_LG } from "../ui/iconSize";

import { api, errText } from "../api";
import { relTime } from "../lib/format";
import { markColorVar, marksMemo } from "../lib/marks";
import { kindOf } from "../memory/labels";
import { projectsOf, useStore, type SearchKind } from "../store";
import type { MarkHit, MemoryHit, Project, SearchFields, SearchHit, SearchScope } from "../types";
import { SpaceMark } from "../ui/SpaceMark";

import "./CommandPalette.css";

const SCOPE_LABEL: Record<SearchScope, string> = {
  space: tr("Current space"),
  project: tr("Current project"),
  all: tr("All"),
};

/** 匹配字段标签。与 store 里的 searchFields 一一对应。 */
const FIELD_LABEL: Record<keyof SearchFields, string> = {
  title: tr("Title"),
  body: tr("Body"),
  filename: tr("File name"),
};
const FIELD_KEYS: (keyof SearchFields)[] = ["title", "body", "filename"];

/** 工程组最多几条：它是捷径，不是工程列表，多了会把文档结果挤出视野 */
const PROJECT_MAX = 5;

const KINDS: { id: SearchKind; label: string; tip: string }[] = [
  { id: "docs", label: tr("Documents"), tip: tr("Search documents (Tab to switch)") },
  { id: "marks", label: tr("Highlights"), tip: tr("Search highlighted text and notes (Tab to switch)") },
  { id: "memory", label: tr("Memory"), tip: tr("Search agent memory titles, descriptions and text (Tab to switch)") },
];

/** 结果行里的片段：命中词标出来。 */
function Snip({ h }: { h: { before: string; matched: string; after: string } }) {
  if (!h.matched && !h.after) return null;
  return (
    <div className="cmdk-hit-snip">
      {h.before}
      {h.matched && <mark>{h.matched}</mark>}
      {h.after}
    </div>
  );
}

/** 文本里第一处命中标出来。大小写不敏感；没命中原样返回。 */
function hl(text: string, q: string): ReactNode {
  if (!q) return text;
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return text;
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + q.length)}</mark>
      {text.slice(i + q.length)}
    </>
  );
}

export function CommandPalette() {
  const open = useStore((s) => s.paletteOpen);
  const setOpen = useStore((s) => s.setPaletteOpen);
  const openDoc = useStore((s) => s.openDoc);
  const openMemory = useStore((s) => s.openMemory);
  const kind = useStore((s) => s.searchKind);
  const setKind = useStore((s) => s.setSearchKind);
  const config = useStore((s) => s.config);
  const spaceId = useStore((s) => s.currentSpaceId);
  const projectId = useStore((s) => s.currentProjectId);
  const wantScope = useStore((s) => s.searchScope);
  const setSearchScope = useStore((s) => s.setSearchScope);
  const searchFields = useStore((s) => s.searchFields);
  const setSearchFields = useStore((s) => s.setSearchFields);
  const selectProject = useStore((s) => s.selectProject);
  const toggleSidebar = useStore((s) => s.toggleSidebar);

  // 上下文缺席时（还没选工程 / 一个空间都没有）自动退到能用的范围，
  // 否则用户会对着一个永远搜不到东西的浮层发呆
  const scope: SearchScope =
    wantScope === "project" && !projectId
      ? spaceId
        ? "space"
        : "all"
      : wantScope === "space" && !spaceId
        ? "all"
        : wantScope;

  const scoped = useMemo(() => {
    if (scope === "project") return projectId ? 1 : 0;
    if (scope === "space") return projectsOf(config, spaceId).length;
    return config?.projects.length ?? 0;
  }, [scope, config, spaceId, projectId]);

  /** projectId → 空间名。搜全部时用它标出结果来自哪个空间。 */
  const spaceOfProject = useMemo(() => {
    const names = new Map(config?.spaces.map((x) => [x.id, x.name]) ?? []);
    return new Map(
      config?.projects.map((p) => [p.id, names.get(p.spaceId) ?? ""]) ?? [],
    );
  }, [config]);

  /** spaceId → 空间。工程组要画空间标识块。 */
  const spaceById = useMemo(() => new Map(config?.spaces.map((x) => [x.id, x]) ?? []), [config]);

  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [marks, setMarks] = useState<MarkHit[]>([]);
  const [memHits, setMemHits] = useState<MemoryHit[]>([]);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const seq = useRef(0);

  // 打开时聚焦并全选上次的词：接着搜直接改，换个词直接打
  useEffect(() => {
    if (!open) return;
    setActive(0);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, [open]);

  // 标注：打开或换范围时拉一次，之后标注有增删改就重拉（面板开着时在正文里加高亮也会刷新）
  useEffect(() => {
    if (!open || kind !== "marks") return;
    let alive = true;
    const load = () =>
      api
        .marksList({
          projectId: scope === "project" ? (projectId ?? undefined) : undefined,
          spaceId: scope === "space" ? (spaceId ?? undefined) : undefined,
        })
        .then((r) => {
          if (!alive) return;
          setMarks(r);
          setError(null);
        })
        .catch((e) => alive && setError(errText(e)));
    void load();
    const unsub = marksMemo.subscribe(() => void load());
    return () => {
      alive = false;
      unsub();
    };
  }, [open, kind, scope, spaceId, projectId]);

  // 标注的过滤与排序在前端做：有查询词时批注命中的排前面，其余按时间倒序（列表本身已是）
  const q = query.trim();
  const markHits = useMemo(() => {
    if (kind !== "marks") return [];
    const lq = q.toLowerCase();
    const has = (s: string | null | undefined) => !!s && s.toLowerCase().includes(lq);
    const list = lq
      ? marks.filter((h) => has(h.mark.text) || has(h.mark.note) || has(h.title))
      : marks;
    if (!lq) return list;
    return [...list].sort((a, b) => Number(has(b.mark.note)) - Number(has(a.mark.note)));
  }, [kind, marks, q]);
  useEffect(() => setActive(0), [markHits]);

  // 工程组：大小写不敏感子串。当前空间的排前，其次名字以查询词开头的，其余保持栏 1 的顺序
  const projHits = useMemo<Project[]>(() => {
    if (kind !== "docs" || !q || !config) return [];
    const lq = q.toLowerCase();
    const rank = (p: Project) =>
      (p.spaceId === spaceId ? 0 : 2) + (p.name.toLowerCase().startsWith(lq) ? 0 : 1);
    return config.projects
      .filter((p) => p.name.toLowerCase().includes(lq))
      .map((p, i) => ({ p, i, r: rank(p) }))
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .slice(0, PROJECT_MAX)
      .map((x) => x.p);
  }, [kind, q, config, spaceId]);
  // 工程组随输入即时变（文档结果要等去抖），序号先归零，免得停在一个已经不存在的位置
  useEffect(() => setActive(0), [projHits]);
  const np = projHits.length;

  // 去抖搜索（文档 / 记忆）
  useEffect(() => {
    if (!open || kind === "marks") return;
    const q = query.trim();
    if (!q) {
      setHits([]);
      setMemHits([]);
      setBusy(false);
      return;
    }
    const mine = ++seq.current;
    setBusy(true);
    const range = {
      projectId: scope === "project" ? (projectId ?? undefined) : undefined,
      spaceId: scope === "space" ? (spaceId ?? undefined) : undefined,
    };
    const t = setTimeout(() => {
      const job: Promise<() => void> =
        kind === "memory"
          ? api.memorySearch(q, range).then((r) => () => setMemHits(r))
          : api.searchDocs(q, { ...range, fields: searchFields }).then((r) => () => setHits(r));
      job
        .then((apply) => {
          if (mine !== seq.current) return; // 过期响应，丢弃
          apply();
          setActive(0);
          setBusy(false);
          setError(null);
        })
        .catch((e) => {
          if (mine !== seq.current) return;
          setError(errText(e));
          setBusy(false);
        });
    }, 140);
    return () => clearTimeout(t);
  }, [query, open, kind, scope, spaceId, projectId, searchFields]);

  /** 当前列表的条数，键盘上下与 Enter 按它走 */
  const total =
    kind === "marks" ? markHits.length : kind === "memory" ? memHits.length : np + hits.length;

  // 键盘选中项滚进视野
  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-idx="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  if (!open) return null;

  /** 标注结果：打开文档并定位到那条高亮。 */
  function pickMark(h: MarkHit, pin = false) {
    openDoc(h.projectId, h.rel, {
      jump: { line: h.mark.line, query: "", markId: h.mark.id },
      pin,
      title: h.title,
    });
    setOpen(false);
  }

  /** 记忆结果：栏 2 切到记忆并打开那一条。 */
  function pickMemory(h: MemoryHit, pin = false) {
    openMemory(h.projectId, h.key, { pin, title: h.title });
    setOpen(false);
  }

  /** 工程结果：切到它（跨空间先换空间），并让栏 2 露出来 —— 切了工程却看不到它的清单等于没切。 */
  function pickProject(p: Project) {
    // selectProject 自己会换空间、退出「全部工程」。别先调 selectSpace：
    // 它会落到新空间最近用过的工程（没有才是第一个），没开标签时还会替它打开入口文档
    selectProject(p.id);
    // 收起与专注模式下栏 2 都在窗口外；toggleSidebar 在专注模式下会先退出专注
    const st = useStore.getState();
    if (st.sidebarCollapsed || st.focusMode) toggleSidebar();
    setOpen(false);
  }

  /** pin：⌘+Enter / ⌘+单击开固定标签，否则占预览位，与栏 2 的规则一致。 */
  function pick(hit: SearchHit, pin = false) {
    // 带上命中行与关键词：正文滚到那一行、查找条高亮全部命中，
    // 否则搜到了也只是落在文档顶部
    openDoc(hit.projectId, hit.rel, {
      jump: { line: hit.line, query: query.trim() },
      pin,
      title: hit.title,
    });
    setOpen(false);
  }

  return (
    <div className="cmdk-overlay" onMouseDown={() => setOpen(false)}>
      <div className="cmdk" onMouseDown={(e) => e.stopPropagation()}>
        <div className="cmdk-input">
          <Search size={ICON_LG} />
          <input
            ref={inputRef}
            value={query}
            placeholder={
              kind === "marks"
                ? tr("Search highlights and notes in {0} {0|project|projects}, or leave empty for recent ones", scoped)
                : kind === "memory"
                  ? tr("Search agent memory in {0} {0|project|projects}…", scoped)
                  : tr("Search in {0} {0|project|projects}…", scoped)
            }
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                // 空间弹框也在 window 上听 Esc，不拦住会两个一起关
                e.stopPropagation();
                setOpen(false);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((i) => Math.min(i + 1, total - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((i) => Math.max(i - 1, 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                const pin = e.metaKey || e.ctrlKey;
                if (kind === "marks" && markHits[active]) pickMark(markHits[active], pin);
                else if (kind === "memory" && memHits[active]) pickMemory(memHits[active], pin);
                else if (kind === "docs" && active < np) pickProject(projHits[active]);
                else if (kind === "docs" && hits[active - np]) pick(hits[active - np], pin);
              } else if (e.key === "Tab") {
                // Tab 在文档、标注、记忆之间轮转，不用挪手去点；⇧Tab 反向
                e.preventDefault();
                const i = KINDS.findIndex((k) => k.id === kind);
                setKind(KINDS[(i + (e.shiftKey ? KINDS.length - 1 : 1)) % KINDS.length].id);
              }
            }}
          />
          {busy && <span className="cmdk-busy" />}
        </div>

        <div className="cmdk-scopes">
          {/* 搜什么：文档、标注还是记忆。放最前面，它决定了后面范围与字段的含义 */}
          <div className="cmdk-kind-group" role="tablist">
            {KINDS.map((k) => (
              <button
                key={k.id}
                role="tab"
                aria-selected={kind === k.id}
                className={`cmdk-kind${kind === k.id ? " active" : ""}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setKind(k.id)}
                title={k.tip}
              >
                {k.label}
              </button>
            ))}
          </div>
          <div className="cmdk-scope-group">
            {(["space", "project", "all"] as SearchScope[]).map((sc) => {
              // 没有当前工程/空间时这两个范围点了也没意义，直接禁用
              const disabled =
                (sc === "project" && !projectId) || (sc === "space" && !spaceId);
              return (
                <button
                  key={sc}
                  className={`cmdk-scope${scope === sc ? " active" : ""}`}
                  disabled={disabled}
                  onMouseDown={(e) => e.preventDefault()} // 别把焦点从输入框抢走
                  onClick={() => setSearchScope(sc)}
                >
                  {SCOPE_LABEL[sc]}
                </button>
              );
            })}
          </div>
          {/* 匹配字段：多选，至少保留一个 —— 全关掉等于搜不到任何东西。标注与记忆没有字段之分 */}
          {kind === "docs" && (
          <div className="cmdk-field-group">
            <span className="cmdk-field-label">{tr("Fields")}</span>
            {FIELD_KEYS.map((f) => {
              const on = searchFields[f];
              return (
                <button
                  key={f}
                  className={`cmdk-field${on ? " on" : ""}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    // 只剩一个亮着时再点它不关，避免「搜了但必然空」的困惑
                    const rest = FIELD_KEYS.filter((k) => k !== f && searchFields[k]).length;
                    if (on && rest === 0) return;
                    setSearchFields({ ...searchFields, [f]: !on });
                  }}
                >
                  {FIELD_LABEL[f]}
                </button>
              );
            })}
          </div>
          )}
        </div>

        <div className="cmdk-list" ref={listRef}>
          {error ? (
            <div className="cmdk-empty">{error}</div>
          ) : kind === "marks" ? (
            markHits.length === 0 ? (
              <div className="cmdk-empty">
                {marks.length === 0
                  ? tr("No highlights yet ({0}). Select text in a document to highlight it", SCOPE_LABEL[scope])
                  : tr("No highlights found for “{0}”", q)}
              </div>
            ) : (
              markHits.map((h, i) => (
                <button
                  key={h.mark.id}
                  data-idx={i}
                  className={`cmdk-hit cmdk-mark${i === active ? " active" : ""}`}
                  style={{ "--sw": `var(${markColorVar(h.mark.color)})` } as CSSProperties}
                  onMouseEnter={() => setActive(i)}
                  onClick={(e) => pickMark(h, e.metaKey || e.ctrlKey)}
                >
                  <div className="cmdk-hit-head">
                    <span className="cmdk-hit-title">{hl(h.title, q)}</span>
                    <span className="cmdk-hit-loc">
                      {scope === "all" && spaceOfProject.get(h.projectId) && (
                        <>
                          {spaceOfProject.get(h.projectId)}
                          <span className="cmdk-sep">/</span>
                        </>
                      )}
                      {h.projectName}
                      <span className="cmdk-sep">/</span>
                      {h.rel}
                    </span>
                    <span className="cmdk-mark-time">{relTime(h.mark.createdAt)}</span>
                  </div>
                  <div className="cmdk-mark-text">{hl(h.mark.text, q)}</div>
                  {h.mark.note && <div className="cmdk-mark-note">{hl(h.mark.note, q)}</div>}
                </button>
              ))
            )
          ) : !query.trim() ? (
            <div className="cmdk-empty">
              {tr("Type to search · {0} · {1}", SCOPE_LABEL[scope], kind === "memory" ? tr("Agent memory") : tr("Documents"))}
            </div>
          ) : kind === "memory" ? (
            memHits.length === 0 && !busy ? (
              <div className="cmdk-empty">{tr("No memories found for “{0}”", query.trim())}</div>
            ) : (
              memHits.map((h, i) => (
                <button
                  key={`${h.projectId}:${h.key}`}
                  data-idx={i}
                  className={`cmdk-hit${i === active ? " active" : ""}`}
                  onMouseEnter={() => setActive(i)}
                  onClick={(e) => pickMemory(h, e.metaKey || e.ctrlKey)}
                >
                  <div className="cmdk-hit-head">
                    <span className={`mc-kind ${kindOf(h.kind).cls}`}>{kindOf(h.kind).label}</span>
                    <span className="cmdk-hit-title">{hl(h.title, q)}</span>
                    <span className="cmdk-hit-loc">
                      {scope === "all" && spaceOfProject.get(h.projectId) && (
                        <>
                          {spaceOfProject.get(h.projectId)}
                          <span className="cmdk-sep">/</span>
                        </>
                      )}
                      {h.projectName}
                      {h.workdir && (
                        <>
                          <span className="cmdk-sep">/</span>
                          {h.workdir}
                        </>
                      )}
                    </span>
                    <span className="cmdk-mark-time">{relTime(h.mtime)}</span>
                  </div>
                  <Snip h={h} />
                </button>
              ))
            )
          ) : (
            <>
              {np > 0 && (
                <>
                  <div className="cmdk-group">{tr("Projects")}</div>
                  {projHits.map((p, i) => {
                    const sp = spaceById.get(p.spaceId) ?? null;
                    return (
                      <button
                        key={p.id}
                        data-idx={i}
                        className={`cmdk-hit cmdk-proj${i === active ? " active" : ""}`}
                        onMouseEnter={() => setActive(i)}
                        onClick={() => pickProject(p)}
                      >
                        <SpaceMark space={sp} size={16} />
                        <span className="cmdk-hit-title">{hl(p.name, q)}</span>
                        <span className="cmdk-proj-space">
                          {sp?.name}
                          {p.id === projectId && tr(" · current")}
                        </span>
                      </button>
                    );
                  })}
                  {hits.length > 0 && <div className="cmdk-group">{tr("Documents")}</div>}
                </>
              )}
              {hits.length === 0 && !busy ? (
                np > 0 ? (
                  <div className="cmdk-empty cmdk-empty-tail">{tr("No documents contain “{0}”", q)}</div>
                ) : (
                  <div className="cmdk-empty">{tr("Nothing found for “{0}”", q)}</div>
                )
              ) : (
                hits.map((h, j) => {
                  const i = np + j;
                  return (
                    <button
                      key={`${h.projectId}:${h.rel}`}
                      data-idx={i}
                      className={`cmdk-hit${i === active ? " active" : ""}`}
                      onMouseEnter={() => setActive(i)}
                      onClick={(e) => pick(h, e.metaKey || e.ctrlKey)}
                    >
                      <div className="cmdk-hit-head">
                        <span className="cmdk-hit-title">{h.title}</span>
                        <span className="cmdk-hit-loc">
                          {/* 搜全部时结果可能横跨空间，标出来才知道命中的是哪一份 */}
                          {scope === "all" && spaceOfProject.get(h.projectId) && (
                            <>
                              {spaceOfProject.get(h.projectId)}
                              <span className="cmdk-sep">/</span>
                            </>
                          )}
                          {h.projectName}
                          <span className="cmdk-sep">/</span>
                          {h.rel}
                          {h.line > 0 && <span className="cmdk-line">:{h.line}</span>}
                        </span>
                      </div>
                      <Snip h={h} />
                    </button>
                  );
                })
              )}
            </>
          )}
        </div>

        <div className="cmdk-foot">
          <kbd>↑</kbd>
          <kbd>↓</kbd>
          <span>{tr("Select")}</span>
          <kbd>
            {/* kbd 里代替字符的符号，与旁边 ↑ ↓ 同大，不取 iconSize 三档 */}
            <CornerDownLeft size={10} />
          </kbd>
          <span>{tr("Open")}</span>
          <kbd>{"esc"}</kbd>
          <span>{tr("Close")}</span>
          {total > 0 && (
            <span className="cmdk-count">
              {tr("{1}: {0}", total, kind === "marks" ? tr("Highlights") : kind === "memory" ? tr("Memory") : tr("Results"))}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
