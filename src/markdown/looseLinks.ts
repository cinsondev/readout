/**
 * 容忍路径里没编码的空格：`![](assets/my image.png)`、`[说明](docs/部署 方案.md)`。
 *
 * CommonMark 不认这种写法（要写成 `<assets/my image.png>` 或 `my%20image.png`），整段会原样显示成文字；
 * 但 Typora、Obsidian 都认，从那边写出来的文档在这里就「图片不见了」。
 *
 * 只在解析失败之后补救：能被正常解析的链接根本不是文本节点，不会走到这里，标准行为不变。
 * 规则刻意保守 —— 目标必须以文件扩展名结尾（可带 `#锚点`），
 * 免得把正文里的「[注意](见下 一节)」这类方括号加圆括号的普通文字误认成链接。
 * 与维基链接插件一样只改文本节点：代码、行内代码、已有链接都不碰。
 */

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  title?: string | null;
  alt?: string | null;
  children?: MdNode[];
}

// !? [文字] (含空白的目标 可选的 "标题")。文字里不允许方括号与换行，目标里不允许括号、尖括号与换行
const LOOSE = /(!?)\[([^[\]\n]*)\]\(([^()<>\n]*\s[^()<>\n]*)\)/g;
/** 目标得像个文件：以扩展名结尾，可带锚点 */
const FILE_LIKE = /\.[a-z0-9]{1,8}(#[^\s]*)?$/i;
const SKIP = new Set(["link", "linkReference", "definition", "code", "inlineCode", "html", "yaml", "image"]);

/** 拆出目标与标题：`a b.png "说明"` → [`a b.png`, `说明`]。 */
function destination(raw: string): { url: string; title: string | null } | null {
  const m = /^(.*?)\s+"([^"]*)"$/.exec(raw.trim());
  const url = (m ? m[1] : raw).trim();
  if (!url || !FILE_LIKE.test(url)) return null;
  return { url, title: m ? m[2] : null };
}

function split(value: string): MdNode[] | null {
  LOOSE.lastIndex = 0;
  if (!LOOSE.test(value)) return null;
  // matchAll 会连 lastIndex 一起复制，不归零就从第一处匹配之后开始找，正好漏掉它
  LOOSE.lastIndex = 0;
  const out: MdNode[] = [];
  let last = 0;
  for (const m of value.matchAll(LOOSE)) {
    const dest = destination(m[3]);
    if (!dest) continue;
    const at = m.index ?? 0;
    if (at > last) out.push({ type: "text", value: value.slice(last, at) });
    const label = m[2];
    out.push(
      m[1]
        ? { type: "image", url: dest.url, title: dest.title, alt: label }
        : { type: "link", url: dest.url, title: dest.title, children: [{ type: "text", value: label }] },
    );
    last = at + m[0].length;
  }
  if (!out.length) return null;
  if (last < value.length) out.push({ type: "text", value: value.slice(last) });
  return out;
}

/** remark 插件：把解析失败、留在文本里的「带空格路径的链接 / 图片」补成节点。 */
export function remarkLooseLinks() {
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
