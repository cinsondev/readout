/**
 * 相对链接落到清单里的哪一篇。作者写链接的习惯五花八门：省略扩展名（VitePress / Docusaurus）、
 * 指向目录靠 README 兜底（GitHub）、大小写与磁盘不符（macOS 不区分大小写，写错了作者自己照样能开）、
 * 文件名的 Unicode 组合形式不同（NFD / NFC）—— 这里按「越精确越优先」依次试。
 * 只查清单不碰磁盘；越出挂载点的仍交给 Rust，`links.rs` 用的是同一套候选。
 */
import { fileStem, isMarkdownTarget } from "../lib/path";
import { resolveWiki, type WikiIndex } from "./wikiLinks";

export interface DocIndex {
  known: Set<string>;
  /** NFC + 小写 → 清单里的原样 rel，只在原样查不到时用 */
  folded: Map<string, string[]>;
}

const fold = (rel: string) => rel.normalize("NFC").toLowerCase();

export function buildDocIndex(rels: Iterable<string>): DocIndex {
  const known = new Set(rels);
  const folded = new Map<string, string[]>();
  for (const rel of known) {
    const key = fold(rel);
    const list = folded.get(key);
    if (list) list.push(rel);
    else folded.set(key, [rel]);
  }
  return { known, folded };
}

const EXTS = [".md", ".markdown", ".mdx"];
// readme.md 之类的大小写变体由 folded 兜住，这里只列规范写法
const INDEX = ["README.md", "index.md"];

/**
 * 链接可能指向的文档，按优先级排：原样 → 补扩展名 → 当目录找入口文档。
 * `named` = 链接末段是个名字；`docs/`、`..` 这类末段是目录本身，补扩展名会拼出它的兄弟文件。
 */
function candidates(rel: string, named: boolean): string[] {
  if (isMarkdownTarget(rel)) return [rel];
  const dir = rel ? `${rel}/` : "";
  return [...(rel && named ? EXTS.map((e) => rel + e) : []), ...INDEX.map((n) => dir + n)];
}

function lookup(rel: string, idx: DocIndex): string | null {
  if (idx.known.has(rel)) return rel;
  const hits = idx.folded.get(fold(rel));
  if (!hits) return null;
  // 大小写敏感的文件系统上可能同时有 a.md 与 A.md：组合形式一致的优先，其余多选一不猜
  const nfc = rel.normalize("NFC");
  return hits.find((h) => h.normalize("NFC") === nfc) ?? (hits.length === 1 ? hits[0] : null);
}

/** 链接写的路径（`linkPath` 之后）末段是不是个名字，而不是 `docs/`、`.`、`..`。 */
export function namesFile(path: string): boolean {
  const tail = path.slice(path.lastIndexOf("/") + 1);
  return tail !== "" && tail !== "." && tail !== "..";
}

/** 工程内相对路径 → 清单里实际的那篇文档；对不上返回 null。 */
export function matchDoc(rel: string, named: boolean, idx: DocIndex): string | null {
  for (const c of candidates(rel, named)) {
    const hit = lookup(c, idx);
    if (hit) return hit;
  }
  return null;
}

/**
 * 原路径失效时按文件名找（文档挪了位置、链接没跟着改）：同目录优先，其次全工程唯一，
 * 多处同名不替用户猜。只用于写了 md 扩展名的链接 —— 没扩展名的可能本来就不是文档。
 */
export function movedDoc(rel: string, cur: string, wiki: WikiIndex): string | null {
  if (!isMarkdownTarget(rel)) return null;
  const hit = resolveWiki(fileStem(rel), cur, wiki);
  return hit.kind === "ok" && hit.rel !== rel ? hit.rel : null;
}
