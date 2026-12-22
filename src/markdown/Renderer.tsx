/**
 * Markdown 渲染器。
 *
 * 三件 docsify 时代靠 DOM 后处理干的事，这里全在组件映射里做掉：
 *   1) 相对图片 → 自定义资源协议（webview 拿不到裸文件路径）
 *   2) 相对 .md 链接 → 应用内导航，而不是让 webview 真的跳走
 *   3) ```mermaid → 图表组件
 *
 * 另外给每个块级元素带上源文件行号（data-line）：搜索结果只知道「第 N 行」，
 * 正文要能据此滚过去。行号来自 remark 的 position，不做二次解析。
 *
 * 原生 HTML（README 的居中 logo、`<details>` 折叠、`<img width>`）经 rehype-raw 解析后
 * 必须过 rehype-sanitize 白名单：webview 里不能执行脚本、不能有 on* 事件与 style。
 * 插件顺序有讲究：sanitize 会给 id 加 `user-content-` 前缀，所以 slug 与行号放在它之后，
 * 标题 id 才是目录与页内锚点认的那个；原生 HTML 自带的 id 仍带前缀，锚点跳转时两种都试。
 *
 * 链接分三种处理：在当前工程清单里的直接打开；不在的（写错了、或 `../` 越出
 * 挂载点跨到别的工程）交给 Rust 解析落在哪个工程，跨挂载点的相对链接不能因此失效。
 * 单击占预览标签，⌘+单击 / 中键开固定的新标签，与栏 2 的规则一致。
 *
 * 导出 PDF 时同一套渲染跑在打印窗口里（`print`）：纸上点不了的链接（文档间、页内锚点、维基链接）
 * 退成纯文本，只有外链保留 href —— PDF 阅读器里它还能点。
 *
 * **元素组件必须是模块级的稳定引用。** react-markdown 把 `components` 里的值当元素类型用，
 * 若在 `useMemo` 里以闭包定义，`scan` 一换引用它们就都是新类型，React 会卸载重建
 * 整篇的代码块与图表 —— shiki 重新高亮、mermaid 重新渲染，正文闪一下。
 * 所以动态数据（当前工程、清单、导航动作）走 context，组件本身不变；
 * 正文本体再按 `text` memo，清单刷新不会触发重新解析 markdown。
 */
import { tr } from "../i18n";
import { createContext, memo, useContext, useMemo, type ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeSlug from "rehype-slug";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import { openUrl } from "@tauri-apps/plugin-opener";
import { FILE_MANAGER } from "../lib/keys";

import { api } from "../api";
import { isExternal, isLocalAbsolute, isMarkdownTarget, linkPath, resolveRel, safeDecode } from "../lib/path";
import { activeTabOf, useStore, type OpenOpts } from "../store";
import { CodeBlock } from "./CodeBlock";
import { buildDocIndex, matchDoc, movedDoc, namesFile, type DocIndex } from "./docLinks";
import { FRONT_TAG, FrontMatter, rehypeFrontSlot, remarkFrontStash } from "./FrontMatter";
import { Mermaid } from "./Mermaid";
import { lineEndOf, lineOf } from "./hast";
import { remarkLooseLinks } from "./looseLinks";
import { ExternalImage, LocalImage, ResolvedImage } from "./MdImage";
import { MdTable } from "./Table";
import { buildWikiIndex, remarkWikiLinks, resolveWiki, type WikiIndex } from "./wikiLinks";

import "./markdown.css";
import "./RawHtml.css";

/** hast 节点里我们只关心的两个字段。 */
interface HastLike {
  type: string;
  properties?: Record<string, unknown>;
  children?: HastLike[];
  position?: { start: { line: number }; end: { line: number } };
}

/**
 * rehype 插件：把源文件行号写进每个元素的 data-line。
 * 结束行另记一份（data-line-end）：「复制给 agent」要给出选区横跨的行范围，
 * 只有起始行的话，落在长列表第 7 项里的选区会被报成列表开头那一行。
 */
function rehypeLines() {
  return (tree: HastLike) => {
    const walk = (n: HastLike) => {
      if (n.type === "element" && n.position) {
        n.properties = {
          ...(n.properties ?? {}),
          dataLine: n.position.start.line,
          dataLineEnd: n.position.end.line,
        };
      }
      n.children?.forEach(walk);
    };
    walk(tree);
  };
}

type Schema = NonNullable<Parameters<typeof rehypeSanitize>[0]>;
const BASE_ATTRS = defaultSchema.attributes ?? {};
const BASE_PROTOCOLS = defaultSchema.protocols ?? {};
/**
 * 盘符。sanitize 按「冒号前是协议」判断，`C:\x` 会被当成协议 `C` 拦掉 —— 这正是 Windows 上
 * Typora 插的绝对路径图片整张消失的原因。单字母不会是真正的 URL 协议，放行它们只放行了盘符。
 * 比较区分大小写，两种都要列。
 */
const DRIVES = [..."abcdefghijklmnopqrstuvwxyz"].flatMap((c) => [c, c.toUpperCase()]);

/**
 * 原生 HTML 白名单：在 GitHub 那套默认规则上只放开阅读要用的。
 * 默认已经允许 details / summary / kbd / sub / sup / br，以及全局的 align、width、height；
 * 这里补几个排版标签，并把 style 之类会变成 CSS 注入或「整块原样露出来」的标签连内容一起删掉
 * （不在白名单里的标签默认只剥壳留内容，`<style>` 的规则文本就会显示在正文里）。
 */
const SANITIZE: Schema = {
  ...defaultSchema,
  tagNames: [
    ...(defaultSchema.tagNames ?? []),
    "mark", "u", "small", "abbr", "cite", "dfn", "figure", "figcaption", "caption", "center",
  ],
  attributes: {
    ...BASE_ATTRS,
    // 维基链接插件给 <a> 挂的目标名，解析在 MdA 里按工程清单做
    a: [...(BASE_ATTRS.a ?? []), "dataWiki"],
  },
  // 本机绝对路径（盘符、file:）交给组件按挂载范围换算；图片另外放行 data:（<img> 里的 SVG 不会执行脚本）
  protocols: {
    ...BASE_PROTOCOLS,
    href: [...(BASE_PROTOCOLS.href ?? []), "file", ...DRIVES],
    src: [...(BASE_PROTOCOLS.src ?? []), "data", "file", ...DRIVES],
  },
  strip: [
    ...(defaultSchema.strip ?? []),
    "style", "template", "iframe", "object", "embed", "noembed", "noframes", "noscript", "textarea", "title", "xmp",
  ],
};

/**
 * 页内锚点的目标。标题 id 由 rehype-slug 在 sanitize 之后生成，不带前缀；
 * 原生 HTML 里写的 id / name、GFM 脚注的 id 经过 sanitize 带了 `user-content-` 前缀，
 * 而指向它们的 href 没有 —— 所以原样、加前缀、按 name 都认。
 *
 * 只在正文里找，不用 `document.getElementById`：标题 `## Root` 的 id 是 `root`，
 * 全局查会先命中应用自己的挂载点 `#root`，点了不滚。
 */
function anchorTarget(id: string): Element | null {
  const pre = CSS.escape(`user-content-${id}`);
  return document.querySelector(
    `.markdown-body [id="${CSS.escape(id)}"], .markdown-body [id="${pre}"], .markdown-body [name="${pre}"]`,
  );
}

/** 链接是否越出了挂载点（`..` 多于层级数）。越界的不能在本工程内解析。 */
function escapesRoot(currentDocRel: string, target: string): boolean {
  const clean = linkPath(target);
  if (!clean || clean.startsWith("/")) return false;
  const base = currentDocRel.split("/").slice(0, -1);
  let depth = base.length;
  for (const seg of clean.split("/")) {
    if (seg === "..") {
      depth--;
      if (depth < 0) return true;
    } else if (seg && seg !== ".") depth++;
  }
  return false;
}

/** 元素组件从 context 取的动态数据。 */
interface RenderCtx {
  pid: string;
  cur: string;
  /** 清单是否已就位；未就位时不判断「链接是否失效」 */
  hasScan: boolean;
  docs: DocIndex;
  /** 清单按文件名分桶，给维基链接查目标 */
  wiki: WikiIndex;
  openDoc: (projectId: string, rel: string, opts?: OpenOpts) => void;
  notify: (msg: string | null) => void;
  /** 渲染的是一条记忆：链接指向同目录的另一条记忆，而不是工程里的文档 */
  mem: { projectId: string; key: string } | null;
  openMemory: (projectId: string, key: string, opts?: { pin?: boolean }) => void;
  /** 渲染给打印窗口：站内链接转纯文本 */
  print: boolean;
}

/** 同一个记忆目录里的另一条记忆的 key（key = agent|workdir|file）。 */
function siblingKey(key: string, file: string): string {
  const i = key.lastIndexOf("|");
  return `${key.slice(0, i + 1)}${file}`;
}

const Ctx = createContext<RenderCtx>({
  pid: "",
  cur: "",
  hasScan: false,
  docs: buildDocIndex([]),
  wiki: new Map(),
  openDoc: () => {},
  notify: () => {},
  mem: null,
  openMemory: () => {},
  print: false,
});

// 代码块的语言信息挂在内层 <code> 上，所以在 pre 这层拆
const MdPre: Components["pre"] = ({ children, node }) => {
  const child = Array.isArray(children) ? children[0] : children;
  const props = (child as { props?: { className?: string; children?: unknown } })?.props;
  const cls = props?.className ?? "";
  const raw = String(props?.children ?? "").replace(/\n$/, "");
  const lang = /language-([\w+#.-]+)/.exec(cls)?.[1];
  const line = lineOf(node);
  const end = lineEndOf(node);
  if (lang === "mermaid") {
    return (
      <div data-line={line} data-line-end={end}>
        <Mermaid code={raw} />
      </div>
    );
  }
  return (
    <div data-line={line} data-line-end={end}>
      <CodeBlock lang={lang} code={raw} />
    </div>
  );
};

const MdImg: Components["img"] = ({ src, alt, title, width, height, node }) => {
  const { pid, cur, mem } = useContext(Ctx);
  const raw = typeof src === "string" ? src : "";
  if (!raw) return null;
  // README 里 `<img width="120" align="right">` 是排版意图，要原样带下去；
  // align 不在 React 的 img 类型里，从 hast 节点取再当普通属性透传
  const align = node?.properties?.align;
  const size = {
    width,
    height,
    ...(typeof align === "string" ? { align } : {}),
  } as Record<string, unknown>;
  const common = { alt: alt ?? "", title, size };
  // 外链和 data: 原样交给 webview
  if (isExternal(raw)) return <ExternalImage src={raw} {...common} />;
  // 记忆目录不是资源协议能访问的根，本地图片只留替代文字
  if (mem) return <span className="md-img-alt">{alt || raw}</span>;
  // 越出挂载点、写成本机绝对路径的：落在哪个工程要先问 Rust，才拼得出协议 URL
  if (isLocalAbsolute(raw) || escapesRoot(cur, raw)) {
    return <ResolvedImage projectId={pid} fromRel={cur} target={raw} {...common} />;
  }
  return <LocalImage projectId={pid} rel={resolveRel(cur, raw)} fromRel={cur} target={raw} {...common} />;
};

/** `[[名字]]`：记忆里指向同目录的另一条记忆，文档里在工程清单中按文件名找。 */
function WikiA({ name, children }: { name: string; children: ReactNode }) {
  const { pid, cur, hasScan, wiki, openDoc, notify, mem, openMemory } = useContext(Ctx);
  const file = `${name.split("#")[0].trim()}.md`;

  if (mem) {
    return (
      <a
        href={file}
        className="link-doc"
        title={file}
        onClick={(e) => {
          e.preventDefault();
          openMemory(mem.projectId, siblingKey(mem.key, file), { pin: e.metaKey || e.ctrlKey });
        }}
      >
        {children}
      </a>
    );
  }

  const hit = hasScan ? resolveWiki(name, cur, wiki) : null;
  const rel = hit?.kind === "ok" ? hit.rel : null;
  const follow = (pin: boolean) => {
    if (rel) openDoc(pid, rel, { pin });
    else if (hit?.kind === "ambiguous") notify(tr("{0} documents share this name, so the target is unclear: {1}", hit.candidates.length, name));
    else if (hit) notify(tr("No such document in this project: {0}", name));
    else notify(tr("The document list is still loading. Try again in a moment"));
  };
  const title =
    rel ??
    (hit?.kind === "ambiguous"
      ? tr("Several documents share this name:\n{0}", hit.candidates.join("\n"))
      : hit
        ? tr("No such document in this project: {0}", name)
        : name);
  return (
    <a
      href={rel ?? file}
      // 与 MdA 的文档链接一致，悬停预览靠这两个属性取目标
      data-doc-pid={rel ? pid : undefined}
      data-doc-rel={rel ?? undefined}
      className={hit && !rel ? "link-doc link-missing" : "link-doc"}
      title={title}
      onClick={(e) => {
        e.preventDefault();
        follow(e.metaKey || e.ctrlKey);
      }}
      onAuxClick={(e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        follow(true);
      }}
    >
      {children}
    </a>
  );
}

const MdA: Components["a"] = ({ href, children, node, id }) => {
  const { pid, cur, hasScan, docs, wiki, openDoc, notify, mem, openMemory, print } = useContext(Ctx);
  // 纸面上只有外链还有意义（PDF 里能点）；其余链接留着链接色只会让人以为能点
  if (print) return href && isExternal(href) ? <a href={href}>{children}</a> : <>{children}</>;
  const wikiName = node?.properties?.dataWiki;
  if (typeof wikiName === "string") return <WikiA name={wikiName}>{children}</WikiA>;
  const target = href ?? "";
  // 原生 HTML 里的 `<a name="x">` / `<a id="x">` 是锚点目标，id / name 要留着才跳得过来
  if (!target) {
    const name = node?.properties?.name;
    return <a id={id} {...(typeof name === "string" ? { name } : {})}>{children}</a>;
  }

  // 记忆里的相对 .md 链接（含 [[名字]]）指向同一目录的另一条记忆
  if (mem && !target.startsWith("#") && !isExternal(target)) {
    const file = linkPath(target);
    const sibling = file.endsWith(".md") && !file.includes("/");
    return (
      <a
        href={target}
        className={sibling ? "link-doc" : "link-file link-missing"}
        title={sibling ? file : tr("Relative paths in memories can’t be opened: {0}", target)}
        onClick={(e) => {
          e.preventDefault();
          if (sibling) openMemory(mem.projectId, siblingKey(mem.key, file), { pin: e.metaKey || e.ctrlKey });
          else notify(tr("Relative paths in memories can’t be opened: {0}", target));
        }}
      >
        {children}
      </a>
    );
  }

  // 页内锚点：自己滚，不改 location（改了会让 webview 认为发生了导航）
  if (target.startsWith("#")) {
    return (
      <a
        href={target}
        // 脚注引用自己也是回跳的目标（#fnref-1），id 不能丢
        id={id}
        onClick={(e) => {
          e.preventDefault();
          anchorTarget(safeDecode(target.slice(1)))?.scrollIntoView({
            behavior: "smooth",
            block: "start",
          });
        }}
      >
        {children}
      </a>
    );
  }

  // 外部链接：交给系统浏览器，绝不在 webview 里打开
  if (isExternal(target)) {
    return (
      <a
        href={target}
        title={target}
        onClick={(e) => {
          e.preventDefault();
          void openUrl(target);
        }}
      >
        {children}
      </a>
    );
  }

  // 项目内相对链接：先在清单里按各种常见写法找（见 docLinks.ts），越界的、写成本机绝对路径的留给 Rust
  const rel = resolveRel(cur, target);
  const escaped = escapesRoot(cur, target) || isLocalAbsolute(target);
  const local = escaped ? null : matchDoc(rel, namesFile(linkPath(target)), docs);
  // 原路径哪种写法都对不上时，按文件名找挪了位置的那篇
  const moved = !escaped && !local ? movedDoc(rel, cur, wiki) : null;
  const shown = local ?? moved;
  const isDoc = local !== null || isMarkdownTarget(rel);
  // 清单已就位、目标是文档、却哪儿都找不到 → 标成「可能失效」；
  // 越界的另算，它可能落在别的工程里，点了才知道
  const missing = isDoc && !escaped && hasScan && !shown;
  const cls = isDoc ? "link-doc" : "link-file";

  /** 非文档（pdf / 图片 / 压缩包…）交给系统默认应用。路径校验、以及哪些类型不能直接打开，都在 Rust 侧。 */
  function openFile(projectId: string, fileRel: string) {
    api
      .openProjectFile(projectId, fileRel)
      .then((opened) => {
        if (!opened) notify(tr("Files of this type are not opened directly. Shown in {0} instead", FILE_MANAGER));
      })
      .catch((err) => notify(String(err)));
  }

  /** 清单里找不到的：交给 Rust 看它落在哪个已挂载工程（含清单不收的目录），最后才按文件名兜底。 */
  async function openElsewhere(pin: boolean) {
    if (!pid) return;
    let hit;
    try {
      hit = await api.linkResolve(pid, cur, target);
    } catch (err) {
      notify(String(err));
      return;
    }
    if (hit) {
      if (isMarkdownTarget(hit.rel)) openDoc(hit.projectId, hit.rel, { pin });
      else openFile(hit.projectId, hit.rel);
    } else if (moved) {
      openDoc(pid, moved, { pin });
      notify(tr("The original path no longer exists. Opened by file name: {0}", moved));
    } else if (escaped) {
      notify(tr("The link points to a folder that is not mounted: {0}", linkPath(target)));
    } else {
      notify(tr("File not found: {0}", linkPath(target)));
    }
  }

  const follow = (pin: boolean) => {
    if (local) openDoc(pid, local, { pin });
    else if (isDoc || escaped) void openElsewhere(pin);
    else if (pid) openFile(pid, rel);
  };
  return (
    <a
      href={target}
      // 悬停预览靠这两个属性取目标文档；只给确定在本工程内的文档链接打
      data-doc-pid={shown ? pid : undefined}
      data-doc-rel={shown ?? undefined}
      className={missing ? `${cls} link-missing` : escaped ? `${cls} link-cross` : cls}
      title={
        moved
          ? tr("The original path no longer exists. Matched by file name: {0}", moved)
          : missing
            ? tr("File not found: {0}", rel)
            : escaped
              ? tr("In another mounted folder: {0}", linkPath(target))
              : (local ?? rel)
      }
      onClick={(e) => {
        e.preventDefault();
        follow(e.metaKey || e.ctrlKey);
      }}
      onAuxClick={(e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        follow(true);
      }}
    >
      {children}
    </a>
  );
};

/** front matter 占位 → 元信息卡。记忆模式下页头已有名字与描述，卡片里略过。 */
function MdFront({ node }: { node?: { properties?: Record<string, unknown> } }) {
  const { mem } = useContext(Ctx);
  const p = node?.properties ?? {};
  return (
    <FrontMatter
      raw={String(p.dataRaw ?? "")}
      h1={String(p.dataH1 ?? "")}
      line={typeof p.dataLine === "number" ? p.dataLine : undefined}
      hideLead={mem !== null}
    />
  );
}

// 占位是自定义标签名，不在 Components 的键类型里，只能断言
const COMPONENTS = {
  pre: MdPre,
  img: MdImg,
  a: MdA,
  table: MdTable,
  [FRONT_TAG]: MdFront,
} as Components;

const REMARK_PLUGINS = [remarkGfm, remarkFrontmatter, remarkFrontStash, remarkLooseLinks, remarkWikiLinks];
// 顺序：raw 把原生 HTML 并进树 → sanitize 过白名单 → 之后才生成标题 id、行号、元信息卡占位，
// 它们是我们自己加的，不该被加前缀或被白名单拦下
const REHYPE_PLUGINS = [
  rehypeRaw,
  [rehypeSanitize, SANITIZE],
  rehypeSlug,
  rehypeLines,
  rehypeFrontSlot,
] as NonNullable<Parameters<typeof ReactMarkdown>[0]["rehypePlugins"]>;
// 脚注 id 交给 sanitize 统一加一次前缀；remark-rehype 默认也加，两次叠加后 id 与 href 对不上
const REMARK_REHYPE = { clobberPrefix: "" };

/**
 * react-markdown 默认只放行 http / https / mailto 这几种协议，其余清空 —— 与上面 sanitize 的放行保持一致：
 * 本机绝对路径交给 MdImg / MdA 按挂载范围换算，data: 只认图片。
 */
function urlTransform(url: string, key: string): string {
  if (isLocalAbsolute(url)) return url;
  if (key === "src" && /^data:image\//i.test(url)) return url;
  return defaultUrlTransform(url);
}

/** 正文本体。只依赖 text：清单刷新、切主题都不该重新解析 markdown。 */
const MarkdownBody = memo(function MarkdownBody({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={REMARK_PLUGINS}
      rehypePlugins={REHYPE_PLUGINS}
      remarkRehypeOptions={REMARK_REHYPE}
      urlTransform={urlTransform}
      components={COMPONENTS}
    >
      {text}
    </ReactMarkdown>
  );
});

export function Renderer({
  text,
  memory = null,
  doc = null,
  print = false,
}: {
  text: string;
  /** 渲染的是一条记忆时传入，链接按记忆目录解析 */
  memory?: { projectId: string; key: string } | null;
  /** 渲染的不是当前标签那一篇时传入（打印窗口没有标签栏） */
  doc?: { projectId: string; rel: string } | null;
  /** 渲染给打印窗口 */
  print?: boolean;
}) {
  const tabProject = useStore((s) => activeTabOf(s)?.projectId ?? null);
  const tabRel = useStore((s) => activeTabOf(s)?.rel ?? null);
  const projectId = doc?.projectId ?? tabProject;
  const docRel = doc?.rel ?? tabRel;
  // 清单是栏 2 那个工程的，和当前标签不一定是同一个（点了别的工程还没开文档、临时查看）。
  // 不是同一个就视为没有清单：拿别人的清单判断链接会把好链接标成失效
  const scan = useStore((s) => {
    const t = activeTabOf(s);
    return t && !t.externalDir && t.projectId === s.currentProjectId ? s.scan : null;
  });
  const openDoc = useStore((s) => s.openDoc);
  const notify = useStore((s) => s.notify);
  const openMemory = useStore((s) => s.openMemory);
  const memProject = memory?.projectId ?? null;
  const memKey = memory?.key ?? null;
  const mem = useMemo(
    () => (memProject && memKey !== null ? { projectId: memProject, key: memKey } : null),
    [memProject, memKey],
  );

  /** 当前工程的文档清单，用来判断链接是否指向真实存在的文档。 */
  const docs = useMemo(() => buildDocIndex(scan?.flat.map((d) => d.rel) ?? []), [scan]);
  const wiki = useMemo(() => buildWikiIndex(docs.known), [docs]);

  const ctx = useMemo<RenderCtx>(
    () => ({
      pid: projectId ?? "",
      cur: docRel ?? "",
      hasScan: scan !== null,
      docs,
      wiki,
      openDoc,
      notify,
      mem,
      openMemory,
      print,
    }),
    [projectId, docRel, scan, docs, wiki, openDoc, notify, mem, openMemory, print],
  );

  return (
    <Ctx.Provider value={ctx}>
      <MarkdownBody text={text} />
    </Ctx.Provider>
  );
}
