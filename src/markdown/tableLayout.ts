/**
 * 表格列的折行规则。纯函数，只看 hast，不做 DOM 测量 —— 渲染那一刻就定好，不会先排一遍再跳一下。
 *
 * 要解决的是自动布局的老毛病：`width: 100%` 下浏览器按 max-content 比例分宽度，
 * 「功能域 | 一大段说明」这种表，长列把宽度全吃掉，短列被挤到 min-content ——
 * 而中文的 min-content 是一个字，于是「规范管理」被折成「规范管 / 理」。
 *
 * 规则按「显示宽度」（CJK / 全角算 2，其余算 1）给每列分三类：
 *   - short：整列（含表头）都不超过 SHORT_MAX，整列不折行。这类是「标签」，折开就读不成词了。
 *   - head ：内容都短，只有表头长。内容不折，表头允许折成两行左右 —— 不能让一个长表头把整列撑宽。
 *   - long ：内容本身长，允许折行，但给一个最小宽度，免得被压成一两个字宽的竖条。
 * 列全是 short 时表格可能比正文宽，那就横向滚动：标签被折开比滚一下更难读。
 */

/** 只用到的 hast 字段 */
export interface HNode {
  type: string;
  tagName?: string;
  value?: string;
  children?: HNode[];
}

type ColKind = "short" | "head" | "long";

interface ColPlan {
  kind: ColKind;
  /** 折行列的最小宽度（em）。short 列不需要 */
  minEm?: number;
  /** 全屏时折行列的目标宽度（em）：全屏按自然宽度排，但一段长说明不该拉成一整行 */
  wideEm?: number;
}

export interface TablePlan {
  cols: ColPlan[];
  /** 表体行数（不含表头） */
  rows: number;
  /** 首列是不是适合冻结：只冻结标签型的首列，长说明列冻住会把可滚动的区域吃掉 */
  freeze: boolean;
  /** 列数多到值得给全屏按钮，哪怕此刻恰好没溢出 */
  many: boolean;
}

/**
 * 整列不折行的上限：约 10 个汉字宽。实测文档里「规范管理」「推送与校验」「前端 / 后端」
 * 这类标签列都在 4~8 个汉字，英文的 `config.json`、`Authentication` 也在 20 以内；
 * 再长就是句子了，句子折行不伤可读性。
 */
const SHORT_MAX = 20;
/** 折行列最小宽度的上限（em）：约 12 个汉字一行，再窄中文就读得磕磕绊绊 */
const MIN_EM_CAP = 12;
/** 全屏时折行列的最大宽度（em）：约 36 个汉字，舒适的单行阅读长度 */
const WIDE_EM_CAP = 36;
/** 达到这个列数就给全屏按钮 */
const MANY_COLS = 6;
/** 行内代码的左右内边距约合一个字符宽 */
const CODE_PAD = 1;
/** 等宽字体里一个半角字符约 0.55em（行内代码本身还缩小到 0.87em，这里取宽松值） */
const MONO_EM = 0.55;
/** 行内代码按整体不断开算的上限（em）：再长的路径就让它断，别把整张表撑出正文栏 */
const ATOM_CAP_EM = 24;

/** 东亚宽字符（CJK、假名、谚文、全角符号、emoji）算 2，其余算 1。 */
function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

/** 一段文字的显示宽度。空白按 HTML 的规则折叠成一个空格、首尾不计。 */
function displayWidth(s: string): number {
  const t = s.replace(/\s+/g, " ").trim();
  let w = 0;
  for (const ch of t) w += isWide(ch.codePointAt(0)!) ? 2 : 1;
  return w;
}

/**
 * 单元格里最长的行内代码（em）。行内代码带 `word-break: break-word`，被挤时会从中间断开，
 * `src/a/Table.tsx` 断成「Table.ts / x」比中文折行还难认，所以它的宽度要算进列的最小宽度。
 */
function cellAtomEm(cell: HNode): number {
  let em = 0;
  const walk = (n: HNode) => {
    if (n.type !== "element") return;
    if (n.tagName === "code") {
      const text = (n.children ?? []).map(textOf).join("");
      em = Math.max(em, Math.min(displayWidth(text) * MONO_EM + CODE_PAD, ATOM_CAP_EM));
      return;
    }
    n.children?.forEach(walk);
  };
  cell.children?.forEach(walk);
  return Math.ceil(em);
}

const textOf = (n: HNode): string =>
  n.type === "text" ? (n.value ?? "") : (n.children ?? []).map(textOf).join("");

/** 单元格的显示宽度：按 `<br>` 拆成几行，取最宽的一行。 */
function cellWidth(cell: HNode): number {
  const lines: number[] = [];
  let text = "";
  let pad = 0;
  const flush = () => {
    lines.push(displayWidth(text) + pad);
    text = "";
    pad = 0;
  };
  const walk = (n: HNode) => {
    if (n.type === "text") {
      text += n.value ?? "";
    } else if (n.type === "element") {
      // 单元格里的 `<br>` 经 rehype-raw 已是元素节点（Renderer 的插件顺序里它排第一），不会再有 raw 文本
      if (n.tagName === "br") {
        flush();
        return;
      }
      if (n.tagName === "code") pad += CODE_PAD;
      n.children?.forEach(walk);
    }
  };
  cell.children?.forEach(walk);
  flush();
  return Math.max(...lines);
}

const elems = (n: HNode | undefined, tag?: string) =>
  (n?.children ?? []).filter((c) => c.type === "element" && (!tag || c.tagName === tag));

/** 每列表头宽度与表体最大宽度。GFM 表格没有合并单元格，第 i 个格子就是第 i 列。 */
function measureTable(table: HNode): {
  head: number[];
  body: number[];
  atom: number[];
  rows: number;
} {
  const head: number[] = [];
  const body: number[] = [];
  const atom: number[] = [];
  let rows = 0;
  for (const section of elems(table)) {
    const isHead = section.tagName === "thead";
    for (const tr of elems(section, "tr")) {
      if (!isHead) rows++;
      elems(tr).forEach((cell, i) => {
        const w = cellWidth(cell);
        const into = isHead ? head : body;
        into[i] = Math.max(into[i] ?? 0, w);
        atom[i] = Math.max(atom[i] ?? 0, cellAtomEm(cell));
      });
    }
  }
  return { head, body, atom, rows };
}

/** 显示宽度 → em：一个汉字约 1em，一个半角字符约 0.5em。 */
const toEm = (w: number) => Math.ceil(w / 2);

/** 按每列的表头宽度 / 表体最大宽度定折行规则（见文件头的三类）。 */
function planColumns(
  head: number[],
  body: number[],
  rows = 0,
  atom: number[] = [],
): TablePlan {
  const n = Math.max(head.length, body.length);
  const cols: ColPlan[] = [];
  for (let i = 0; i < n; i++) {
    const h = head[i] ?? 0;
    const b = body[i] ?? 0;
    if (Math.max(h, b) <= SHORT_MAX) {
      cols.push({ kind: "short" });
    } else if (b <= SHORT_MAX) {
      // 表头折成两行左右即可；内容本来就不折，列宽至少是内容宽
      const minEm = Math.min(Math.max(toEm(b), Math.ceil(h / 4)), MIN_EM_CAP);
      cols.push({ kind: "head", minEm });
    } else {
      const w = Math.max(h, b);
      const minEm = Math.max(Math.min(toEm(w), MIN_EM_CAP), atom[i] ?? 0);
      cols.push({ kind: "long", minEm, wideEm: Math.max(Math.min(toEm(w), WIDE_EM_CAP), minEm) });
    }
  }
  return {
    cols,
    rows,
    freeze: n >= 2 && cols[0].kind !== "long",
    many: n >= MANY_COLS,
  };
}

/** 入口：从 `<table>` 的 hast 节点算出整张表的列计划。 */
export function planTable(table: HNode | undefined): TablePlan {
  if (!table) return { cols: [], rows: 0, freeze: false, many: false };
  const { head, body, atom, rows } = measureTable(table);
  return planColumns(head, body, rows, atom);
}
