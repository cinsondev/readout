/**
 * `[[名字]]` / `[[名字|显示文字]]` 维基链接。
 *
 * 语法层（remark 插件）只做「认出来、变成带标记的链接节点」，不解析目标：
 * 正文按 text memo，解析结果却依赖工程清单与当前文档，放进插件就得随清单重新解析整篇。
 * 所以目标名挂在 `data-wiki` 上，点击 / 判断失效交给组件映射里的 `MdA` 按 context 去算。
 *
 * 只改文本节点：代码块、行内代码在 mdast 里本就不是 text，天然跳过；
 * 已经在链接里的文字不再嵌一层链接（嵌套 <a> 是非法 HTML）。
 */
import { fileStem, isMarkdownTarget } from "../lib/path";

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
  data?: { hProperties?: Record<string, unknown> };
}

// 名字里不允许 [ ] 与换行，免得把 `[[a]] 和 [[b]]` 吞成一个
const WIKI = /\[\[([^[\]\n|]+?)(?:\|([^[\]\n]+?))?\]\]/g;

/** 子树不再进入的节点：链接内部不能再套链接，其余是非文本或原样输出的节点。 */
const SKIP = new Set(["link", "linkReference", "definition", "code", "inlineCode", "html", "yaml"]);

function split(value: string): MdNode[] | null {
  WIKI.lastIndex = 0;
  if (!WIKI.test(value)) return null;
  WIKI.lastIndex = 0;
  const out: MdNode[] = [];
  let last = 0;
  for (const m of value.matchAll(WIKI)) {
    const at = m.index ?? 0;
    const target = m[1].trim();
    if (!target) continue;
    if (at > last) out.push({ type: "text", value: value.slice(last, at) });
    const label = (m[2] ?? "").trim() || target;
    out.push({
      type: "link",
      // href 只是给悬停时看的，真正的目标由 data-wiki 决定
      url: `${target.split("#")[0]}.md`,
      children: [{ type: "text", value: label }],
      data: { hProperties: { dataWiki: target } },
    });
    last = at + m[0].length;
  }
  if (last < value.length) out.push({ type: "text", value: value.slice(last) });
  return out;
}

/** remark 插件：把文本里的维基链接拆成 link 节点。 */
export function remarkWikiLinks() {
  return (tree: MdNode) => {
    const walk = (n: MdNode) => {
      if (!n.children || SKIP.has(n.type)) return;
      const next: MdNode[] = [];
      let changed = false;
      for (const c of n.children) {
        const parts = c.type === "text" && c.value ? split(c.value) : null;
        if (parts) {
          next.push(...parts);
          changed = true;
        } else {
          walk(c);
          next.push(c);
        }
      }
      if (changed) n.children = next;
    };
    walk(tree);
  };
}

/** 工程清单按「小写文件名（去扩展名）」分桶，维基链接按名字查。 */
export type WikiIndex = Map<string, string[]>;

export function buildWikiIndex(rels: Iterable<string>): WikiIndex {
  const idx: WikiIndex = new Map();
  for (const rel of rels) {
    if (!isMarkdownTarget(rel)) continue;
    const key = fileStem(rel).toLowerCase();
    const list = idx.get(key);
    if (list) list.push(rel);
    else idx.set(key, [rel]);
  }
  return idx;
}

export type WikiHit =
  | { kind: "ok"; rel: string }
  | { kind: "missing" }
  | { kind: "ambiguous"; candidates: string[] };

const dirOf = (rel: string) => rel.slice(0, Math.max(0, rel.lastIndexOf("/")));
const stemPath = (rel: string) => rel.replace(/\.(md|markdown|mdx)$/i, "").toLowerCase();

/**
 * 解析维基链接目标。同目录优先 —— 记忆目录、笔记库里互链的几乎都是邻居，
 * 父目录挂载时别处的同名文件不该抢走它；其次全工程唯一匹配。
 * 多处同名又不在同目录的不替用户猜，标成失效并在 title 里列出候选。
 */
export function resolveWiki(target: string, cur: string, idx: WikiIndex): WikiHit {
  // `#标题` 部分暂不跳转，只按文档匹配
  const name = target.split("#")[0].trim().replace(/^\/+/, "").replace(/\.(md|markdown|mdx)$/i, "");
  if (!name) return { kind: "missing" };
  const base = name.slice(name.lastIndexOf("/") + 1).toLowerCase();
  const path = name.toLowerCase();
  // 带路径的 `[[dir/名字]]` 要求路径尾部吻合，不带路径的任何目录都算
  const all = (idx.get(base) ?? []).filter((r) => {
    const s = stemPath(r);
    return s === path || s.endsWith(`/${path}`);
  });
  if (all.length === 0) return { kind: "missing" };
  const here = dirOf(cur);
  const near = all.filter((r) => dirOf(r) === here);
  if (near.length > 0) return { kind: "ok", rel: near[0] };
  if (all.length === 1) return { kind: "ok", rel: all[0] };
  return { kind: "ambiguous", candidates: all };
}
