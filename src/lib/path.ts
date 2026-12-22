/** 文档内相对路径的解析。全部按 POSIX 语义处理（Rust 侧返回的 rel 永远用 /）。 */
import { convertFileSrc } from "@tauri-apps/api/core";

/** 取相对路径的目录部分，顶层文件返回空串。 */
function dirname(rel: string): string {
  const i = rel.lastIndexOf("/");
  return i < 0 ? "" : rel.slice(0, i);
}

/** 归一化 `a/./b/../c` → `a/c`。越过根的 `..` 直接丢弃（Rust 侧还会再校验一次）。 */
function normalize(p: string): string {
  const out: string[] = [];
  for (const seg of p.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return out.join("/");
}

export function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * 链接目标的路径部分：去掉锚点与查询串，按段解百分号编码，再把反斜杠当分隔符。
 * 解码不能省：react-markdown 生成 href 时会把中文、空格转成 `%E5…`，
 * 不还原的话所有中文文件名的链接和图片都对不上清单。
 * **先解码、后换反斜杠**：渲染器把 `\` 也编码成了 `%5C`，先换后解的话 `..%5Cimg%5Ca.png`
 * 解出来仍带反斜杠，`..` 认不出来，整段被当成一个文件名（Windows 上的写法因此全部失效）。
 */
export function linkPath(target: string): string {
  const clean = target.split("#")[0].split("?")[0];
  return clean.split("/").map(safeDecode).join("/").replace(/\\/g, "/");
}

/**
 * 把文档里写的链接目标解析成「项目内相对路径」。
 * - 以 / 开头 → 相对项目根
 * - 其余 → 相对当前文档所在目录
 */
export function resolveRel(currentDocRel: string, target: string): string {
  const clean = linkPath(target);
  if (!clean) return "";
  if (clean.startsWith("/")) return normalize(clean);
  return normalize(`${dirname(currentDocRel)}/${clean}`);
}

const MD_EXT = /\.(md|markdown|mdx)$/i;
export const isMarkdownTarget = (p: string) => MD_EXT.test(p);

/**
 * 本机绝对路径：`C:\x`、`C:/x`、`\\server\share`、`file:///…`。
 * Typora 在没设「复制图片到 assets」时插的就是这种。它们看着像「协议:」，但不是外链 ——
 * 要交给 Rust 换算成落在哪个已挂载工程（`asset_resolve` / `link_resolve`），而不是交给系统浏览器。
 * `/x` 不在此列：按约定它是「相对挂载根」，找不到时才由 Rust 当绝对路径再试；
 * `//x` 也不在此列，那是协议相对的网络地址。
 * 渲染器会把反斜杠编码成 `%5C`（`C:\x` 到这里是 `C:%5Cx`），先还原再判断。
 */
export const isLocalAbsolute = (p: string) =>
  /^(file:|[a-z]:([\\/]|$)|\\\\)/i.test(p.replace(/%5c/gi, "\\"));

/** 是否是外部/协议链接（http、mailto、data 等），这类原样交给系统处理。本机绝对路径不算。 */
export const isExternal = (href: string) => /^[a-z][a-z0-9+.-]*:/i.test(href) && !isLocalAbsolute(href);

/**
 * 拼出自定义资源协议 URL（协议的处理见 Rust `protocol.rs`）。
 *
 * 必须经 Tauri 的 `convertFileSrc` 拼，不能自己写 `readout-asset://localhost/…`：
 * WebView2 不支持自定义协议，Windows 上 Tauri 把它挂在 `http://readout-asset.localhost/` 下，
 * 自己拼的地址在 Windows 上一张图都加载不出来。它会把整段（含 /）编码进路径，Rust 侧先整体解码再拆，不受影响。
 */
export function assetUrl(projectId: string, rel: string): string {
  return convertFileSrc(`${projectId}/${rel}`, "readout-asset");
}

/** 文件名去掉扩展名，标签在读到正文标题之前先用它顶着（与 Rust 的 file_stem 一致）。 */
export function fileStem(rel: string): string {
  const name = rel.slice(rel.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * 根目录的路径分隔符。只用于展示：Windows 的根是反斜杠，
 * 拼出来的绝对路径要和资源管理器里看到的一样，复制出去才能直接用。
 */
export function sepOf(root: string): string {
  return root.includes("\\") && !root.includes("/") ? "\\" : "/";
}

/** rel（永远用 /）换成根目录的分隔符，用于展示。 */
export function nativeRel(root: string, rel: string): string {
  const sep = sepOf(root);
  return sep === "/" ? rel : rel.split("/").join(sep);
}
