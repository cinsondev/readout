/**
 * 从 markdown 原文里抽一段纯文本摘录，给链接悬停预览用。
 *
 * 刻意不走 Renderer：预览只需要「这篇讲什么」的几段话，整篇走 react-markdown + shiki
 * 的代价远超收益，而且鼠标划过一串链接时会连续触发。这里按行扫一遍，
 * 丢掉 front matter、代码块、表格、图片，剥掉行内标记，规则粗但够用。
 */

/** 摘录的目标长度：够判断「是不是我要找的那篇」，又不至于把卡片撑成半屏。 */
const TARGET = 300;
/** 最后一段超出时的硬截断位置 */
const HARD_CAP = 420;

export interface Excerpt {
  /** 每段一项；列表项各自成段并带「· 」前缀 */
  paras: string[];
  /** 命中了链接里的 #锚点 时，那个章节的标题文字 */
  section: string | null;
  /** 章节标题在原文里的行号（1 起，含 front matter），与正文的 data-line 同一口径；没命中为 0 */
  line: number;
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const ATX = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const SETEXT = /^\s{0,3}(=+|-+)\s*$/;

/**
 * 与 rehype-slug（github-slugger）同一套规则：小写、去掉标点与符号、空格换成连字符。
 * 中文属于字母类，原样保留 —— 「## 部署流程」的 id 就是「部署流程」。
 */
function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
    .replace(/ /g, "-");
}

/** 剥掉行内 markdown 标记，留下肉眼看到的文字。 */
function stripInline(s: string): string {
  return (
    s
      // 图片整个去掉：摘录里一个 alt 文本没有信息量
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/!\[[^\]]*\]\[[^\]]*\]/g, "")
      // [[目标|显示名]] 取显示名，[[目标]] 取目标
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
      .replace(/\[\[([^\]]+)\]\]/g, "$1")
      // 脚注引用
      .replace(/\[\^[^\]]+\]/g, "")
      // [文字](地址) / [文字][引用]
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1")
      // 自动链接 <https://…>
      .replace(/<((?:https?|mailto):[^>]+)>/g, "$1")
      // HTML 标签与注释
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<\/?[a-zA-Z][^>]*>/g, "")
      // 行内代码保留内容
      .replace(/`+([^`]+)`+/g, "$1")
      // 强调：先粗后斜，下划线只认词边界上的，免得吃掉 snake_case
      .replace(/(\*\*|__)(.+?)\1/g, "$2")
      .replace(/\*([^*\s][^*]*?)\*/g, "$1")
      .replace(/(^|[^\w])_([^_\s][^_]*?)_(?!\w)/g, "$1$2")
      .replace(/~~(.+?)~~/g, "$1")
      .replace(/==(.+?)==/g, "$1")
      // 反斜杠转义
      .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/** front matter 占了开头几行（YAML 的 --- 或 TOML 的 +++）；没有就是 0。 */
function frontMatterLines(lines: string[]): number {
  const open = lines[0]?.trim();
  if (open !== "---" && open !== "+++") return 0;
  for (let i = 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === open || (open === "---" && t === "...")) return i + 1;
  }
  return 0;
}

interface Heading {
  /** 标题所在行（ATX 是本行，setext 是文字那一行） */
  line: number;
  /** 下划线所在行；正文从它之后开始 */
  end: number;
  level: number;
  text: string;
}

/** 列出全部标题，跳过代码块里长得像标题的行。 */
function headingsOf(lines: string[]): Heading[] {
  const out: Heading[] = [];
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const f = FENCE.exec(l);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      continue;
    }
    if (f) {
      fence = f[1];
      continue;
    }
    const a = ATX.exec(l);
    if (a) {
      out.push({ line: i, end: i, level: a[1].length, text: stripInline(a[2]) });
      continue;
    }
    // setext：上一行是普通文字、这一行全是 = 或 -
    const s = SETEXT.exec(l);
    const prev = lines[i - 1];
    if (s && i > 0 && prev.trim() && !ATX.exec(prev) && !/^\s{0,3}([-*+>|]|\d+[.)])/.test(prev)) {
      out.push({ line: i - 1, end: i, level: s[1][0] === "=" ? 1 : 2, text: stripInline(prev) });
    }
  }
  return out;
}

/**
 * 按锚点找章节。先按 rehype-slug 的结果（含重名的 -1 / -2 后缀）精确比，
 * 比不上再把锚点也 slug 一遍宽松比 —— 手写的 `#My Heading` 也能认出来。
 */
function findSection(heads: Heading[], hash: string): Heading | null {
  let want = hash;
  try {
    want = decodeURIComponent(hash);
  } catch {
    /* 非法转义就按原样比 */
  }
  const seen = new Map<string, number>();
  const ids = heads.map((h) => {
    const base = slugify(h.text);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n === 0 ? base : `${base}-${n}`;
  });
  const exact = ids.indexOf(want);
  if (exact >= 0) return heads[exact];
  const loose = slugify(want);
  const i = ids.indexOf(loose);
  return i >= 0 ? heads[i] : null;
}

/** 两段文字接起来：中文之间不加空格，其余补一个。 */
function join(a: string, b: string): string {
  if (!a) return b;
  const cjk = /[\u3000-\u9fff\uff00-\uffef]/;
  return cjk.test(a[a.length - 1]) && cjk.test(b[0]) ? a + b : `${a} ${b}`;
}

/**
 * 抽摘录。`hash` 是链接里 # 之后的部分；命中章节就从那里开始、到下一个同级或更高级标题为止，
 * 命中不了退回文档开头。`title` 用来跳过与标题重复的首个 H1。
 */
export function excerptOf(text: string, hash = "", title = ""): Excerpt {
  const all = text.replace(/\r\n?/g, "\n").split("\n");
  // 行号要和正文的 data-line 对得上，而那边是从原文第一行（含 front matter）数的
  const skip = frontMatterLines(all);
  const lines = skip ? all.slice(skip) : all;
  const heads = headingsOf(lines);
  const sec = hash ? findSection(heads, hash) : null;

  const start = sec ? sec.end + 1 : 0;
  // 章节到下一个同级或更高级标题为止；从开头取的就不设上限，标题只当段落分隔
  const stopAt = sec
    ? (heads.find((h) => h.line > sec.line && h.level <= sec.level)?.line ?? lines.length)
    : lines.length;
  const headLines = new Set<number>();
  for (const h of heads) for (let i = h.line; i <= h.end; i++) headLines.add(i);

  const paras: string[] = [];
  let cur = "";
  let total = 0;
  let fence: string | null = null;
  const flush = () => {
    if (cur) {
      paras.push(cur);
      total += cur.length;
    }
    cur = "";
  };

  for (let i = start; i < stopAt && total + cur.length < TARGET; i++) {
    const raw = lines[i];
    const f = FENCE.exec(raw);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      continue;
    }
    if (f) {
      flush();
      fence = f[1];
      continue;
    }
    if (headLines.has(i)) {
      flush();
      continue;
    }
    const t = raw.trim();
    if (
      !t ||
      /^([-*_]\s*){3,}$/.test(t) || // 分隔线
      /^\|/.test(t) || // 表格
      /^\[[^\]]+\]:\s/.test(t) || // 链接定义
      /^<!--/.test(t) ||
      /^\$\$/.test(t)
    ) {
      flush();
      continue;
    }
    // 引用与列表：去掉前缀；列表项各自成段，读起来才像列表
    let body = t.replace(/^(>\s?)+/, "");
    const item = /^([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/.exec(body);
    if (item) {
      flush();
      body = body.slice(item[0].length);
    }
    const plain = stripInline(body);
    if (!plain) continue;
    cur = item ? `· ${plain}` : join(cur, plain);
    if (item) flush();
  }
  flush();

  // 首段就是标题本身（setext 被跳过了，但有些文档开头会再写一遍标题）：去掉
  if (!sec && paras[0] && title && paras[0] === title) paras.shift();

  // 收尾：总长超出硬上限时截断最后一段
  let sum = 0;
  const out: string[] = [];
  for (const p of paras) {
    if (sum + p.length > HARD_CAP) {
      const room = HARD_CAP - sum;
      if (room > 40) out.push(`${p.slice(0, room).trimEnd()}…`);
      else if (out.length) out[out.length - 1] += "…";
      break;
    }
    out.push(p);
    sum += p.length;
  }
  return { paras: out, section: sec ? sec.text : null, line: sec ? sec.line + skip + 1 : 0 };
}
