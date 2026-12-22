/**
 * 这篇文档的标注列表。按文档顺序排（先行号再块内偏移），不按时间 —— 它是目录的兄弟，
 * 顺序与阅读顺序一致，用户才能把列表和正文对上。
 *
 * 单击滚到那条高亮并闪一下，不弹气泡（阅读优先）；双击打开气泡，其余操作走右键菜单 ——
 * 不做 hover 动作条，200px 宽的条目上浮出一排按钮会盖住文字、误点。
 * 正文滚动时，视口里第一条高亮对应的项标为当前项，与目录的当前章节同一套视觉。
 * 失效（正文改了、找不到原文）的灰显并标出来，顶部给一键清理。
 *
 * 这些标注的主要去处是 coding agent，所以列表底下跟着一个分体按钮：左边复制当前筛出来的全部，
 * 右边选附带哪档指令（修改 / 提问 / 上下文，`lib/agentPrompt.ts`），旁边的眼睛打开预览，
 * 粘贴前就能看到发出去的到底是什么（`components/AgentPreview.tsx`）。放底部而不是筛选行：
 * 窄栏里一行塞不下筛选加动作，而「看完一遍再发」本来就是自上而下的顺序。
 * 筛选就是选择器 —— 只想发带批注的、只想发粉色的，先筛再复制，不另做勾选。
 * 列表自己滚动、按钮跟在列表后面：条目少时紧挨着，多了也始终露在底部。
 *
 * Range 只在正文或列表变化时重建一次，滚动跟随与点击命中都复用这一份，
 * 不在每个 scroll 事件里重新找文本。
 */
import { tr } from "../i18n";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ChevronDown, ClipboardCopy, Eye } from "lucide-react";
import { ICON_MD, ICON_SM } from "../ui/iconSize";

import {
  buildRanges,
  MARK_COLOR_NAMES,
  MARK_COLORS,
  markColorVar,
  revealMark,
  sortByPosition,
  useDocMarks,
  type Found,
} from "../lib/marks";
import { AgentPreview } from "../components/AgentPreview";
import {
  copyMark,
  copyMarks,
  INTENT_DESC,
  INTENT_LABELS,
  INTENT_SHORT,
  marksItems,
  type Intent,
  type PromptItem,
} from "../lib/agentPrompt";
import { copyText, removeMark, removeMarks, updateMark } from "../lib/marksOps";
import type { Mark } from "../types";
import { ContextMenu, type MenuEntry } from "../ui/ContextMenu";

import "./MarksPanel.css";

const INTENTS: Intent[] = ["edit", "ask", "context"];
/** 上次选的指令档位。只记在会话里：切文档时面板会重挂，不能每篇都回到默认档 */
let lastIntent: Intent = "edit";

interface Props {
  container: HTMLElement | null;
  scroller: HTMLElement | null;
  deps: unknown;
  projectId: string;
  rel: string;
  transient: boolean;
  /** 文件原文，复制给 agent 时算行号用 */
  source: string | null;
  onEdit: (mark: Mark) => void;
}

export function MarksPanel({
  container,
  scroller,
  deps,
  projectId,
  rel,
  transient,
  source,
  onEdit,
}: Props) {
  const all = useDocMarks(projectId, rel);
  const marks = useMemo(() => sortByPosition(all), [all]);
  const [onlyNotes, setOnlyNotes] = useState(false);
  const [colorFilter, setColorFilter] = useState<string | null>(null);
  const [stale, setStale] = useState<Set<string>>(() => new Set());
  const [active, setActive] = useState<string | null>(null);
  const [ctx, setCtx] = useState<{ x: number; y: number; mark: Mark } | null>(null);
  const [modeMenu, setModeMenu] = useState<{ x: number; y: number } | null>(null);
  const [intent, setIntentState] = useState<Intent>(lastIntent);
  /** 预览框里的条目：打开那一刻算好，预览与复制的是同一份 */
  const [preview, setPreview] = useState<PromptItem[] | null>(null);
  const setIntent = (it: Intent) => {
    lastIntent = it;
    setIntentState(it);
  };
  const foundRef = useRef<Found[]>([]);
  const activeRef = useRef<string | null>(null);

  // 正文或列表变了：重建一次 Range，顺便得到失效集合
  useEffect(() => {
    if (!container || deps === null) {
      foundRef.current = [];
      setStale(new Set());
      return;
    }
    const r = buildRanges(container, marks);
    foundRef.current = r.found;
    setStale(new Set(r.stale.map((m) => m.id)));
  }, [container, deps, marks]);

  // 跟随滚动：视口里第一条高亮；全都滚过去了就取最后一条
  useEffect(() => {
    if (!scroller || marks.length === 0) return;
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const top = scroller.getBoundingClientRect().top + 8;
        let current: string | null = null;
        for (const { range, mark } of foundRef.current) {
          const r = range.getClientRects()[0];
          if (!r) continue;
          current = mark.id;
          if (r.bottom >= top) break;
        }
        if (current !== activeRef.current) {
          activeRef.current = current;
          setActive(current);
        }
      });
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [scroller, marks, deps]);

  const visible = useMemo(
    () =>
      marks.filter((m) => (!onlyNotes || m.note) && (!colorFilter || m.color === colorFilter)),
    [marks, onlyNotes, colorFilter],
  );
  const staleList = useMemo(() => marks.filter((m) => stale.has(m.id)), [marks, stale]);

  if (transient) return <div className="sp-empty">{tr("Highlights are not saved for quick look documents")}</div>;
  if (marks.length === 0) return <div className="sp-empty">{tr("Select text in the document to highlight it")}</div>;

  const root = container;
  const reveal = (m: Mark) => {
    if (root && scroller) revealMark(root, scroller, m);
  };
  const edit = (m: Mark) => {
    reveal(m);
    onEdit(m);
  };
  const recolor = (m: Mark, c: string) => {
    if (root) void updateMark(root, projectId, rel, m, c, m.note ?? null);
  };
  const remove = (m: Mark) => {
    if (root) void removeMark(root, projectId, rel, m);
  };
  const cleanup = () => {
    if (root) void removeMarks(root, projectId, rel, staleList);
  };
  const toAgent = (m: Mark) => {
    if (root && source !== null) copyMark(root, projectId, rel, source, m);
  };
  const batchToAgent = (intent: Intent) => {
    if (root && source !== null) copyMarks(root, projectId, rel, source, visible, intent);
  };
  const openPreview = () => {
    if (root && source !== null) setPreview(marksItems(root, source, visible));
  };

  const rowMenu = (m: Mark): MenuEntry[] => [
    {
      swatches: MARK_COLORS,
      current: m.color,
      cssVar: markColorVar,
      names: MARK_COLOR_NAMES,
      onPick: (c: string) => recolor(m, c),
    },
    "sep",
    { label: m.note ? tr("Edit note") : tr("Add note"), disabled: stale.has(m.id), onSelect: () => edit(m) },
    { label: tr("Copy for agent"), disabled: source === null, onSelect: () => toAgent(m) },
    { label: tr("Copy text"), onSelect: () => void copyText(m.text) },
    "sep",
    { label: tr("Delete highlight"), danger: true, onSelect: () => remove(m) },
  ];

  const modeItems: MenuEntry[] = INTENTS.map((it) => ({
    label: `${it === intent ? "✓ " : "\u2003"}${INTENT_LABELS[it]}`,
    hint: INTENT_DESC[it],
    onSelect: () => setIntent(it),
  }));

  return (
    <div className="mp">
      <div className="mp-filters">
        <span className="mp-seg">
          <button className={`mp-f${!onlyNotes ? " on" : ""}`} onClick={() => setOnlyNotes(false)}>
            {tr("All")}
          </button>
          <button
            className={`mp-f${onlyNotes ? " on" : ""}`}
            title={tr("Only highlights with notes")}
            onClick={() => setOnlyNotes(true)}
          >
            {tr("Notes")}
          </button>
        </span>
        <span className="mp-colors">
          {MARK_COLORS.map((c) => (
            <button
              key={c}
              className={`mp-sw${colorFilter === c ? " on" : ""}`}
              style={{ "--sw": `var(${markColorVar(c)})` } as CSSProperties}
              title={tr("Only {0}", MARK_COLOR_NAMES[c])}
              onClick={() => setColorFilter(colorFilter === c ? null : c)}
            />
          ))}
        </span>
      </div>

      {staleList.length > 0 && (
        <div className="mp-banner">
          <span>{tr("{0} no longer {0|matches|match} the text", staleList.length)}</span>
          <button onClick={() => cleanup()}>{tr("Clean up")}</button>
        </div>
      )}

      {visible.length === 0 ? (
        <div className="sp-empty">{tr("No highlights match this filter")}</div>
      ) : (
        <ul className="mp-list">
          {visible.map((m) => {
            const isStale = stale.has(m.id);
            return (
              <li
                key={m.id}
                className={`mp-item${m.id === active ? " active" : ""}${isStale ? " stale" : ""}${
                  m.id === ctx?.mark.id ? " menu-open" : ""
                }`}
                style={{ "--sw": `var(${markColorVar(m.color)})` } as CSSProperties}
                onClick={() => reveal(m)}
                onDoubleClick={() => !isStale && edit(m)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setCtx({ x: e.clientX, y: e.clientY, mark: m });
                }}
                title={isStale ? tr("This text is no longer in the document. Right-click to delete") : tr("Click to locate, double-click to edit the note, right-click for more")}
              >
                <div className="mp-main">
                  <div className="mp-text">{m.text}</div>
                  {m.note && <div className="mp-note">{m.note}</div>}
                  {isStale && <div className="mp-stale">{tr("Text changed")}</div>}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {visible.length > 0 && (
        <div className="mp-send">
          <button
            className="mp-send-main"
            disabled={source === null}
            title={tr("Copy the {0} filtered {0|highlight|highlights} with path and line numbers for your agent. Instruction: {1}", visible.length, INTENT_LABELS[intent])}
            onClick={() => batchToAgent(intent)}
          >
            <ClipboardCopy size={ICON_MD} />
            {tr("Copy")}
          </button>
          <button
            className="mp-send-mode"
            title={tr("Instruction added when copying")}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setModeMenu({ x: r.left, y: r.bottom + 4 });
            }}
          >
            {INTENT_SHORT[intent]}
            <ChevronDown size={ICON_SM} />
          </button>
          <button
            className="mp-send-eye"
            disabled={source === null}
            title={tr("Preview what will be copied")}
            onClick={openPreview}
          >
            <Eye size={ICON_MD} />
          </button>
        </div>
      )}

      {ctx && <ContextMenu x={ctx.x} y={ctx.y} items={rowMenu(ctx.mark)} onClose={() => setCtx(null)} />}
      {preview && (
        <AgentPreview
          projectId={projectId}
          rel={rel}
          items={preview}
          intent={intent}
          onIntent={setIntent}
          onClose={() => setPreview(null)}
        />
      )}
      {modeMenu && (
        <ContextMenu x={modeMenu.x} y={modeMenu.y} items={modeItems} onClose={() => setModeMenu(null)} />
      )}
    </div>
  );
}
