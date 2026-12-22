/**
 * 「复制给 agent」：把一段正文（选区或高亮）连同它的位置、用户的批注拼成能直接粘给 coding agent 的提示词。
 *
 * agent 拿到「针对某段的意见」时缺什么就得猜什么，所以每条都带齐四样：
 *   * **路径**：Rust 侧按设置给绝对路径或相对仓库根（`doc_ref_path`），agent 不用先满仓库找文件。
 *   * **行号范围**：复制时从当前 DOM 现算，不用 `Mark.line` —— 那只是建高亮时顶层块的起始行，
 *     文件被外部改过会漂，落在长列表第 7 项里的高亮也会被报成列表开头。
 *   * **章节**：行号漂了 agent 和人都还能凭它对上位置。
 *   * **原文与批注分开标**：引用块放原文、`批注：` 放用户的话，批注里自己带引号或 `>` 也不会混。
 *
 * 引用是渲染后的文字（`**`、反引号、链接语法都没了），agent 拿它 grep 源文件常常对不上，
 * 所以行号才是主锚点：先按 data-line / data-line-end 得到候选行范围，再到这几行原文里
 * 只比字母数字找选中的文字，把范围收窄到真正的那几行。找不到就退回候选范围 —— 宽一点也不能错。
 *
 * 用 Markdown 而不是 XML 标签：Claude Code、Codex、Cursor 都读得懂，用户粘贴前扫一眼也看得懂。
 */
import { tr } from "../i18n";
import { api, errText } from "../api";
import { useStore } from "../store";
import type { Mark } from "../types";
import { buildRanges, sortByPosition } from "./marks";

/** 一段正文在源文件里的位置。行号从 1 起，与 data-line 同一口径（含 front matter）。 */
export interface Loc {
  start: number;
  end: number;
  /** 所在章节，由外到内 */
  section: string[];
}

/**
 * 批量复制时开头那句指令。默认不能是空的（用户每次都得自己补一句「按这些改」），
 * 也不能一律让 agent 改（用户只想讨论时它会擅自改文档），所以分三档由用户挑。
 */
export type Intent = "edit" | "ask" | "context";

export const INTENT_LABELS: Record<Intent, string> = {
  edit: tr("Edit from my notes"),
  ask: tr("Only answer questions"),
  context: tr("Context only"),
};

/** 分体按钮右半边的短名，窄栏里放得下 */
export const INTENT_SHORT: Record<Intent, string> = {
  edit: tr("Edit"),
  ask: tr("Ask"),
  context: tr("Context"),
};

export const INTENT_DESC: Record<Intent, string> = {
  edit: tr("edits the document"),
  ask: tr("changes no files"),
  context: tr("adds no instruction"),
};

const INTENT_LINES: Record<Intent, string | null> = {
  edit: tr("Please revise this document based on my notes. Apply requested edits directly. Answer questions first, then decide whether an edit is needed. Only change the places my notes refer to."),
  ask: tr("Please answer the questions in my notes one by one. Do not change any files yet."),
  context: null,
};

// ———————————————————————— 定位 ————————————————————————

/** 节点所在的、带行号的最内层元素。行内元素（strong、code）也带行号，越内层越准。 */
function lineEl(root: HTMLElement, node: Node): HTMLElement | null {
  const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
  const hit = el?.closest<HTMLElement>("[data-line]") ?? null;
  return hit && root.contains(hit) ? hit : null;
}

/** 元素的结束行。没记的（front matter 卡片）按文本行数估，宁宽勿窄：后面还会按原文收窄。 */
function endLineOf(el: HTMLElement): number {
  const start = Number(el.dataset.line ?? 0);
  const end = Number(el.dataset.lineEnd ?? 0);
  if (end >= start) return end;
  return start + (el.textContent?.split("\n").length ?? 1) + 1;
}

/** 只留字母数字（含中日韩），记下每个字符在原文里的位置。markup、空白、标点都不参与比较。 */
function letters(raw: string): { text: string; map: number[] } {
  let text = "";
  const map: number[] = [];
  let i = 0;
  for (const ch of raw) {
    if (/[\p{L}\p{N}]/u.test(ch)) {
      text += ch;
      for (let k = 0; k < ch.length; k++) map.push(i + k);
    }
    i += ch.length;
  }
  return { text, map };
}

/** 原文第 [s, e] 行里找 needle，返回它横跨的行；找不到返回 null。 */
function narrow(lines: string[], s: number, e: number, needle: string): [number, number] | null {
  const want = letters(needle).text;
  if (!want) return null;
  const starts: number[] = [];
  let hay = "";
  for (let n = s; n <= e; n++) {
    starts.push(hay.length);
    hay += (lines[n - 1] ?? "") + "\n";
  }
  const h = letters(hay);
  const lineAt = (rawPos: number) => {
    let k = 0;
    while (k + 1 < starts.length && starts[k + 1] <= rawPos) k++;
    return s + k;
  };
  const span = (from: number, to: number): [number, number] => [lineAt(h.map[from]), lineAt(h.map[to])];

  const at = h.text.indexOf(want);
  if (at >= 0) return span(at, at + want.length - 1);
  // 整段对不上（中间夹着链接地址之类渲染后看不到的字）：首尾各取一截分别找
  const cut = Math.min(8, Math.floor(want.length / 2));
  if (cut < 2) return null;
  const head = h.text.indexOf(want.slice(0, cut));
  if (head < 0) return null;
  const tail = h.text.indexOf(want.slice(-cut), head);
  return tail >= 0 ? span(head, tail + cut - 1) : [lineAt(h.map[head]), e];
}

/** 选区起点所在的章节链。h1 是否算章节与目录同一规则：只有一个 h1 时它是文档标题，不算。 */
function sectionOf(root: HTMLElement, node: Node): string[] {
  const multiH1 = root.querySelectorAll("h1").length >= 2;
  const stack: { level: number; text: string }[] = [];
  for (const h of root.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")) {
    const level = Number(h.tagName[1]);
    if (level === 1 && !multiH1) continue;
    const before = h.contains(node) || !!(h.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (!before) break;
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    const text = (h.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text) stack.push({ level, text });
  }
  return stack.map((x) => x.text);
}

/** Range 在源文件里的行范围与章节。正文没带行号（理论上不会）时返回 null。 */
function locate(root: HTMLElement, range: Range, source: string): Loc | null {
  const a = lineEl(root, range.startContainer);
  const b = lineEl(root, range.endContainer) ?? a;
  if (!a || !b) return null;
  const s = Number(a.dataset.line ?? 0);
  if (s <= 0) return null;
  const e = Math.max(s, endLineOf(b), endLineOf(a));
  const lines = source.split(/\r?\n/);
  const hit = narrow(lines, s, Math.min(e, lines.length), range.toString());
  const [start, end] = hit ?? [s, e];
  return { start, end, section: sectionOf(root, range.startContainer) };
}

// ———————————————————————— 拼装 ————————————————————————

interface Item {
  text: string;
  note?: string | null;
  /** null = 原文在当前文件里找不到了 */
  loc: Loc | null;
  /** 找不到原文时报「原第几行附近」用 */
  hint?: number;
}

const span = (l: Loc) => (l.start === l.end ? `${l.start}` : `${l.start}-${l.end}`);
const spanZh = (l: Loc) => (l.start === l.end ? tr("line {0}", l.start) : tr("lines {0}–{1}", l.start, l.end));

/** 原文做成引用块。连续空行压成一个，免得引用块被拆成好几段。 */
function quote(text: string): string {
  return text
    .trim()
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .split("\n")
    .map((l) => (l.trim() ? `> ${l}` : ">"))
    .join("\n");
}

function body(item: Item, bareNote: boolean): string {
  const note = item.note?.trim();
  if (note) return tr("{0}\n\nNote: {1}", quote(item.text), note);
  return bareNote ? tr("{0}\n\n(Highlighted only, no note)", quote(item.text)) : quote(item.text);
}

/** 单条：第一行是 `路径:行号（章节）`，agent 和终端都认这种写法。 */
function formatOne(path: string, item: Item): string {
  const head = item.loc
    ? `${path}:${span(item.loc)}${item.loc.section.length ? ` (${item.loc.section.join(" › ")})` : ""}`
    : tr("{0} (originally near line {1}; this text is no longer in the current file)", path, item.hint ?? "?");
  return `${head}\n${body(item, false)}`;
}

/** 批量：指令 + 说明 + 逐条。失效的不悄悄丢掉，单列在末尾并说明原因。 */
export function formatBatch(path: string, items: Item[], intent: Intent): string {
  const live = items.filter((i) => i.loc);
  const gone = items.filter((i) => !i.loc);
  const bareNote = intent !== "context";
  const out: string[] = [];
  const lead = INTENT_LINES[intent];
  if (lead) out.push(lead);
  out.push(
    tr("Below {1|is|are} {1} {1|passage|passages} I marked in `{0}`. Each has its line number in the current file, its section, the quoted text and my note. ", path, items.length) +
      tr("Quotes are rendered text and may omit Markdown syntax, so rely on the line numbers."),
  );
  let n = 0;
  for (const it of live) {
    const loc = it.loc as Loc;
    const sec = loc.section.length ? ` · ${loc.section.join(" › ")}` : "";
    out.push(`### ${++n}. ${spanZh(loc)}${sec}\n${body(it, bareNote)}`);
  }
  if (gone.length) {
    out.push(tr("---\nThe text of the following {0} {0|item|items} is no longer in the current file (it may have been rewritten). For reference only:", gone.length));
    for (const it of gone) out.push(tr("### {0}. Originally near line {1}\n{2}", ++n, it.hint ?? "?", body(it, bareNote)));
  }
  return out.join("\n\n");
}

// ———————————————————————— 复制 ————————————————————————

/** 位置先在调用方同步算好（DOM 此刻就是用户看到的样子），这里只等路径、写剪贴板。 */
async function copyWith(pid: string, rel: string, build: (path: string) => string, done: string) {
  const notify = useStore.getState().notify;
  try {
    const path = await api.docRefPath(pid, rel);
    await api.clipboardWrite(build(path));
    notify(done);
  } catch (e) {
    notify(errText(e));
  }
}

const markItem = (root: HTMLElement, source: string, mark: Mark, range: Range | undefined): Item => ({
  text: mark.text,
  note: mark.note,
  loc: range ? locate(root, range, source) : null,
  hint: mark.line,
});

/** 当前选区（不必先高亮，跨段落也行）。 */
export function copySelection(root: HTMLElement, pid: string, rel: string, source: string) {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  const item: Item = { text: sel.toString(), loc: locate(root, range, source) };
  void copyWith(pid, rel, (p) => formatOne(p, item), tr("Reference copied, ready to paste to your agent"));
}

/** 一条高亮。note 传入时以它为准（气泡里刚写、还没落盘的批注）。 */
export function copyMark(
  root: HTMLElement,
  pid: string,
  rel: string,
  source: string,
  mark: Mark,
  note?: string | null,
) {
  const range = buildRanges(root, [mark]).found[0]?.range;
  const item = markItem(root, source, note === undefined ? mark : { ...mark, note }, range);
  void copyWith(pid, rel, (p) => formatOne(p, item), tr("Copied, ready to paste to your agent"));
}

/** 一批高亮的条目，按文档顺序。位置从此刻的 DOM 算，预览打开后正文再变也不跟着跳。 */
export function marksItems(root: HTMLElement, source: string, marks: Mark[]): Item[] {
  const ranges = new Map(buildRanges(root, marks).found.map((f) => [f.mark.id, f.range]));
  return sortByPosition(marks).map((m) => markItem(root, source, m, ranges.get(m.id)));
}

export type { Item as PromptItem };

/** 写剪贴板并提示。预览框里文本已经拼好，直接交这里。 */
export async function copyPrompt(text: string, done: string): Promise<boolean> {
  const notify = useStore.getState().notify;
  try {
    await api.clipboardWrite(text);
    notify(done);
    return true;
  } catch (e) {
    notify(errText(e));
    return false;
  }
}

export const batchDone = (n: number) => tr("Copied {0} {0|highlight|highlights}, ready to paste to your agent", n);

/** 一批高亮，按文档顺序。 */
export function copyMarks(
  root: HTMLElement,
  pid: string,
  rel: string,
  source: string,
  marks: Mark[],
  intent: Intent,
) {
  if (!marks.length) return;
  const items = marksItems(root, source, marks);
  void copyWith(pid, rel, (p) => formatBatch(p, items, intent), batchDone(items.length));
}
