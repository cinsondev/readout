/**
 * 栏 2 的文档条目。工程清单（树 / 平铺）与「全部工程」共用这一份，
 * 点击规则也一样：单击开预览标签，双击 / ⌘+单击 / 中键开固定标签。
 *
 * 两种形态：
 * - 两行（平铺、全部工程）：第一行标题独占全宽，第二行「位置 · 时间」。
 *   单行时标题、目录、工程名、时间挤在一行里互相抢，窄栏里标题只剩四五个字。
 * - 单行（树视图）：位置已经由树的层级说明了，再给第二行只会更挤。
 *
 * 列表里放什么是按「挑文档时靠什么做决定」取舍的：
 * - 每行都有：标题、位置（目录 / 工程 —— 同名文档靠它区分）、修改时间（平铺就是按它排的）。
 * - 有才显示：读到一半的进度环（没读过的不标 —— 几百篇里大多没读过，每篇挂个点就是噪音；
 *   读完的标题变淡，像访问过的链接）、标注数（> 0 才出现）。
 * - 不放：字数 / 大小（不靠它挑文档）、扩展名与完整路径（进悬停提示）；
 *   两行形态不放文件图标（每行都一样，不带信息还占宽度），树视图的单行仍带，
 *   「读到一半」的小点就挂在它上面。
 */
import { tr } from "../i18n";
import { memo, useMemo } from "react";
import type { CSSProperties, MouseEvent as ReactMouseEvent } from "react";
import { FileText } from "lucide-react";
import { ICON_MD } from "../ui/iconSize";

import { absTime, dirOf, listTime, splitTail } from "../lib/format";
import { useDocMarks } from "../lib/marks";
import { readMemo } from "../lib/readState";
import { tabKey, useStore } from "../store";
import type { DocMeta, Project, ReadState } from "../types";

import "./DocListPane.css";

export const DocRow = memo(function DocRow({
  pid,
  doc,
  depth,
  twoLine,
  project,
  mid,
  dup,
}: {
  pid: string;
  doc: DocMeta;
  depth: number;
  /** 两行形态：第二行给位置与时间。树视图不要（位置由层级说明） */
  twoLine?: boolean;
  /** 「全部工程」里给出所属工程，第二行以工程开头 */
  project?: Project;
  /** 标题开头与清单里别的标题撞车：改用中间省略，保住能区分它们的结尾（见 clashingTitles） */
  mid?: boolean;
  /**
   * 清单里有完全同名的另一篇：第二行改给带文件名的路径。同名的往往还在同一个目录里
   * （一个目录下五份「E2E 测试报告」），只给目录等于没区分
   */
  dup?: boolean;
}) {
  // 按 key 比较是 O(1)：清单可能上千项，每项都去标签数组里找一遍不划算
  const active = useStore((s) => s.activeKey === tabKey(pid, doc.rel));
  // 已读状态：readMemo 是外部 Map，不在 store 里。selector 只在 store 变化时重算，
  // 因此滚动更新进度后不会立刻刷新 —— 下次切工程 / 获焦重扫时同步（有意如此）。
  const readState = useStore((s) => (s.config ? readMemo.get(pid, doc.rel) : null));
  const openDoc = useStore((s) => s.openDoc);
  const marks = useDocMarks(pid, doc.rel);
  const open = (pin: boolean) => openDoc(pid, doc.rel, { pin, title: doc.title });
  const done = readState?.status === "done";
  const dir = dup ? doc.rel.replace(/\.(md|markdown|mdx)$/i, "") : dirOf(doc.rel);
  const where = project ? `${project.name} / ${doc.rel}` : doc.rel;

  const common = {
    onClick: (e: ReactMouseEvent) => open(e.metaKey || e.ctrlKey),
    onDoubleClick: () => open(true),
    onMouseDown: (e: ReactMouseEvent) => e.button === 1 && e.preventDefault(),
    onAuxClick: (e: ReactMouseEvent) => e.button === 1 && open(true),
  };
  const markCount = marks.length > 0 && (
    <span className="dl-marks" title={tr("{0} {0|highlight|highlights}", marks.length)}>
      {marks.length}
    </span>
  );

  if (!twoLine) {
    return (
      <button
        className={`dl-file${active ? " active" : ""}${done ? " done" : ""}`}
        style={{ paddingLeft: 10 + depth * 13 }}
        title={tr("{0}\n{1}\nModified {2}{3}", doc.title, where, absTime(doc.mtime), readHint(readState))}
        {...common}
      >
        <span className="dl-file-icon">
          <FileText size={ICON_MD} />
          {readState?.status === "reading" && <i className="dl-dot" />}
        </span>
        <MidTitle text={doc.title} mid={mid} />
        <span className="dl-spacer" />
        {markCount}
      </button>
    );
  }

  return (
    <button
      className={`dl-file two${active ? " active" : ""}${done ? " done" : ""}`}
      title={tr("{0}\n{1}\nModified {2}{3}", doc.title, where, absTime(doc.mtime), readHint(readState))}
      {...common}
    >
      <span className="dl-gutter">
        {readState?.status === "reading" && <ProgressRing percent={readState.percent} />}
      </span>
      <span className="dl-lines">
        <span className="dl-line1">
          <MidTitle text={doc.title} mid={mid} />
          {markCount}
        </span>
        <span className="dl-line2">
          {project && <ProjectTag project={project} />}
          {project && dir && <span className="dl-sep">/</span>}
          {/* 顶层文件没有目录：第二行只剩时间，不硬凑一个「根目录」 */}
          {dir && (
            <span className="dl-file-dir">
              {/* 外层 rtl 只为把省略号放到左边；里面按原文方向排，斜杠不会被翻到另一头 */}
              <bdi dir="ltr">{dir}</bdi>
            </span>
          )}
          <span className="dl-spacer" />
          <span className="dl-file-time">{listTime(doc.mtime)}</span>
        </span>
      </span>
    </button>
  );
});

function readHint(r: ReadState | null): string {
  if (!r) return "";
  return r.status === "done" ? tr("\nFinished") : tr("\n{0}% read", r.percent);
}

/** 读到一半：一个按进度填充的小环。比「读到 40%」几个字省地方，又比一个点多说了「读到哪」 */
function ProgressRing({ percent }: { percent: number }) {
  const r = 5.5;
  const c = 2 * Math.PI * r;
  const p = Math.max(0.08, Math.min(1, percent / 100));
  return (
    <svg className="dl-ring" width="14" height="14" viewBox="0 0 14 14" aria-label={tr("{0}% read##row", percent)}>
      <circle cx="7" cy="7" r={r} className="dl-ring-bg" />
      <circle
        cx="7"
        cy="7"
        r={r}
        className="dl-ring-fg"
        strokeDasharray={`${c * p} ${c}`}
        transform="rotate(-90 7 7)"
      />
    </svg>
  );
}

/**
 * 标题。默认是普通的尾部省略；`mid` 时改成中间省略：前段可收缩带省略号，末段尽量保留。
 * 放得下时两段首尾相接，和一整段没有区别；放不下才从中间省略。
 *
 * 只对撞车的标题用中间省略：窄栏里一行只放得下七八个字，人人都中间省略的话，
 * 每行都是「开头两三个字 … 结尾几个字」，比只截尾更难读。
 */
function MidTitle({ text, mid }: { text: string; mid?: boolean }) {
  const [head, tail] = useMemo(() => (mid ? splitTail(text) : [text, ""]), [text, mid]);
  // 前段至少留住开头几个字：窄栏里只剩「AI …程代码化重构方案」等于把标题的主语丢了。
  // 下限按字宽现算（CJK 一个字 1em、其余约 0.55em），写死成 em 的话纯英文的短前段会被撑出空隙
  const headMin = useMemo(() => (tail ? `${minWidthEm(head)}em` : undefined), [head, tail]);
  return (
    <span className="dl-file-title">
      <span className="dl-title-h" style={headMin ? { minWidth: headMin } : undefined}>
        {head}
      </span>
      {tail && <span className="dl-title-t">{tail}</span>}
    </span>
  );
}

/** 清单里出现不止一次的标题 */
export function duplicateTitles(titles: Iterable<string>): Set<string> {
  const seen = new Set<string>();
  const out = new Set<string>();
  for (const t of titles) (seen.has(t) ? out : seen).add(t);
  return out;
}

/** 撞车判定看开头几个字：截断后一般就剩这么多 */
const CLASH_PREFIX = 8;

/**
 * 开头 CLASH_PREFIX 个字与清单里另一篇相同、整体却不同的标题 —— 截尾之后它们会长得一模一样
 * （「研发仓库统计报告（2026 年第…」×3）。完全同名的不算：中间省略也分不开，靠行尾的目录名 / 工程名区分。
 */
export function clashingTitles(titles: Iterable<string>): Set<string> {
  const byHead = new Map<string, Set<string>>();
  for (const t of titles) {
    const g = Array.from(t);
    if (g.length <= CLASH_PREFIX) continue;
    const head = g.slice(0, CLASH_PREFIX).join("");
    let set = byHead.get(head);
    if (!set) byHead.set(head, (set = new Set()));
    set.add(t);
  }
  const out = new Set<string>();
  for (const set of byHead.values()) if (set.size > 1) for (const t of set) out.add(t);
  return out;
}

/** 前段开头 HEAD_KEEP 个字的大致宽度（em）。 */
const HEAD_KEEP = 6;
function minWidthEm(head: string): number {
  let w = 0;
  for (const ch of Array.from(head).slice(0, HEAD_KEEP)) {
    w += /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch) ? 1 : 0.55;
  }
  return Math.round(w * 100) / 100;
}

/** 工程小标签：颜色点 + 名字。没设颜色的工程用中性色点，保持每行对齐。 */
function ProjectTag({ project }: { project: Project }) {
  const style = project.color
    ? ({ "--dot": `var(--sc-${project.color})` } as CSSProperties)
    : undefined;
  return (
    <span className="dl-proj" style={style}>
      <i />
      <span className="dl-proj-name">{project.name}</span>
    </span>
  );
}
