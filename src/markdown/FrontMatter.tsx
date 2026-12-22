/**
 * YAML front matter 元信息卡。
 *
 * 它是正文的引子，不是正文：`description` 是读者最想先看到的那一句，单独醒目；
 * 其余标量压成紧凑的键值行，数组变小标签；嵌套对象、长列表（设计 token 那种几十行的）
 * 默认折叠，免得一张卡比正文还长。
 *
 * 数据怎么来：remark-frontmatter 把 `---` 块解析成 mdast 的 yaml 节点，但它到 hast 就丢了。
 * 这里用一对插件经同一个 vfile 接力 —— remark 阶段把原文记进 `file.data`，rehype 阶段
 * 在树里插一个占位元素，组件映射把它渲染成卡片。好处是卡片跟着 markdown 的解析结果走
 * （不另写一套「什么算 front matter」的正则），也跟着正文的 text memo 走，清单刷新不重解析。
 *
 * 占位插在开头的 H1 之后：标题 → 引子 → 正文是读者熟悉的顺序；没有 H1 时才放最前面并补上标题。
 * 占位在 sanitize 之后插入，不经过白名单，也不会被加 `user-content-` 前缀。
 */
import { tr } from "../i18n";
import { memo, useMemo } from "react";
import { parse } from "yaml";
import { openUrl } from "@tauri-apps/plugin-opener";

import "./FrontMatter.css";

/** 占位元素的标签名。自定义名字不会和原生 HTML 里的 div 混在一起。 */
export const FRONT_TAG = "readout-front";

interface VFileLike {
  data: Record<string, unknown>;
}
interface Node {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
  position?: { start: { line: number } };
}

/** remark 插件：把 front matter 原文与起始行交给后面的 rehype 插件。 */
export function remarkFrontStash() {
  return (tree: Node, file: VFileLike) => {
    const y = tree.children?.[0];
    if (y?.type === "yaml" && y.value?.trim()) {
      file.data.readoutFront = { raw: y.value, line: y.position?.start.line ?? 1 };
    }
  };
}

function textOf(n: Node): string {
  if (n.type === "text") return n.value ?? "";
  return (n.children ?? []).map(textOf).join("");
}

/** rehype 插件：在开头的 H1 之后（没有就在最前面）插入元信息卡占位。 */
export function rehypeFrontSlot() {
  return (tree: Node, file: VFileLike) => {
    const fm = file.data.readoutFront as { raw: string; line: number } | undefined;
    if (!fm || !tree.children) return;
    const kids = tree.children;
    const first = kids.findIndex((c) => c.type === "element");
    const afterH1 = first >= 0 && kids[first].tagName === "h1";
    const slot: Node = {
      type: "element",
      tagName: FRONT_TAG,
      // data-line 指向 front matter：搜索命中 description 时能滚到卡片
      properties: { dataLine: fm.line, dataRaw: fm.raw, dataH1: afterH1 ? textOf(kids[first]) : "" },
      children: [],
    };
    kids.splice(afterH1 ? first + 1 : 0, 0, slot);
  };
}

// ——————————————————————— 卡片 ———————————————————————

type Dict = Record<string, unknown>;

const LEAD_KEYS = ["description", "summary", "abstract", "excerpt"];
const TITLE_KEYS = ["title", "name"];
/** 标量行最多露几行，再多就进折叠 —— 引子不该比正文抢眼 */
const MAX_ROWS = 8;
const MAX_TAGS = 16;

const isDict = (v: unknown): v is Dict => typeof v === "object" && v !== null && !Array.isArray(v);
const isScalar = (v: unknown) => v === null || ["string", "number", "boolean"].includes(typeof v);
const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
const COLOR = /^(#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgb|hsl)a?\([\d\s.,%/]+\))$/i;
const URL_RE = /^https?:\/\/\S+$/i;

/** 短标量：一行放得下的才做键值行，长段落、多行文字进折叠。 */
const isShortScalar = (v: unknown) =>
  isScalar(v) && (typeof v !== "string" || (v.length <= 160 && !v.includes("\n")));
const isShortList = (v: unknown): v is unknown[] =>
  Array.isArray(v) && v.every((x) => isScalar(x) && x !== null && String(x).length <= 40);
/** 露在外面的标签行有数量上限；折叠区里不限，一串 spacing 数值竖着排一列更难读 */
const isTagList = (v: unknown): v is unknown[] => isShortList(v) && v.length <= MAX_TAGS;
const isEmpty = (v: unknown) =>
  v === null || v === "" || (Array.isArray(v) && v.length === 0) || (isDict(v) && Object.keys(v).length === 0);

function Scalar({ v }: { v: unknown }) {
  const s = v === null ? "—" : String(v);
  if (typeof v === "string" && URL_RE.test(v)) {
    return (
      <a
        href={v}
        title={v}
        onClick={(e) => {
          e.preventDefault();
          void openUrl(v);
        }}
      >
        {v}
      </a>
    );
  }
  if (typeof v === "string" && COLOR.test(v)) {
    // 设计 token 里的颜色值：配一块色样。值已被正则限定为颜色字面量，内联样式是安全的
    return (
      <span className="fm-color">
        <span className="fm-swatch" style={{ background: v }} />
        {s}
      </span>
    );
  }
  return <span className={typeof v === "string" ? undefined : "fm-lit"}>{s}</span>;
}

function Tags({ list }: { list: unknown[] }) {
  return (
    <span className="fm-tags">
      {list.map((x, i) => (
        <span key={i} className="fm-tag">
          {String(x)}
        </span>
      ))}
    </span>
  );
}

/** 折叠区里的任意值：对象递归成缩进的键值树，数组逐项。 */
function Tree({ v }: { v: unknown }) {
  if (isShortScalar(v)) return <Scalar v={v} />;
  if (typeof v === "string") return <span className="fm-long">{v}</span>;
  if (isShortList(v)) return <Tags list={v} />;
  if (Array.isArray(v)) {
    return (
      <ol className="fm-list">
        {v.map((x, i) => (
          <li key={i}>
            <Tree v={x} />
          </li>
        ))}
      </ol>
    );
  }
  if (isDict(v)) {
    return (
      <dl className="fm-tree">
        {Object.entries(v).map(([k, x]) => (
          <div key={k} className={isShortScalar(x) || isShortList(x) ? "fm-kv" : "fm-kv fm-kv-block"}>
            <dt>{k}</dt>
            <dd>
              <Tree v={x} />
            </dd>
          </div>
        ))}
      </dl>
    );
  }
  return <Scalar v={String(v)} />;
}

interface Props {
  raw: string;
  /** 卡片前面那个 H1 的文字；与 title 相同就不再重复 */
  h1: string;
  /** 记忆页头已经展示了名字与描述，卡片里不再重复 */
  hideLead?: boolean;
  line?: number;
}

export const FrontMatter = memo(function FrontMatter({ raw, h1, hideLead = false, line }: Props) {
  const data = useMemo<{ ok: true; value: unknown } | { ok: false }>(() => {
    try {
      return { ok: true, value: parse(raw) };
    } catch {
      return { ok: false };
    }
  }, [raw]);

  if (!data.ok || !isDict(data.value)) {
    // 解析不了（或顶层不是键值）就原样给出，但折起来，别让一坨 YAML 顶在正文上面
    if (data.ok && isEmpty(data.value)) return null;
    return (
      <div className="fm" data-line={line}>
        <details className="fm-fold">
          <summary>{tr("Metadata{0}", data.ok ? "" : tr(" (invalid YAML, showing the source)"))}</summary>
          <pre className="fm-raw">{raw}</pre>
        </details>
      </div>
    );
  }

  const entries = Object.entries(data.value).filter(([, v]) => !isEmpty(v));
  const pick = (keys: string[]) =>
    entries.find(([k, v]) => keys.includes(k.toLowerCase()) && typeof v === "string" && v.trim());
  const leadE = pick(LEAD_KEYS);
  // 正文已有 H1 时它就是标题，title / name 只作普通字段列出；两个大标题叠在一起反而分不清主次
  const titleE = h1 ? undefined : pick(TITLE_KEYS);
  const used = new Set<string>();
  if (leadE) used.add(leadE[0]);
  if (titleE) used.add(titleE[0]);
  // title 与 name 并存时，没当标题的那个若只是重复 H1 / 标题，也不再显示
  const dupOfHead = (v: unknown) =>
    typeof v === "string" && (norm(v) === norm(h1) || (titleE && norm(v) === norm(String(titleE[1]))));
  for (const [k, v] of entries) {
    if (TITLE_KEYS.includes(k.toLowerCase()) && dupOfHead(v)) used.add(k);
  }

  // 记忆模式下标题与描述由页头展示，这里不再重复
  const lead = hideLead ? null : (leadE?.[1] as string | undefined);
  const title = hideLead || !titleE ? null : String(titleE[1]);
  const rest = entries.filter(([k]) => !used.has(k));
  const rows: [string, unknown][] = [];
  const folded: [string, unknown][] = [];
  for (const e of rest) {
    if (rows.length < MAX_ROWS && (isShortScalar(e[1]) || isTagList(e[1]))) rows.push(e);
    else folded.push(e);
  }

  if (!lead && !title && rows.length === 0 && folded.length === 0) return null;
  const shown = Boolean(lead || title || rows.length);
  const preview = folded.slice(0, 4).map(([k]) => k).join(", ") + (folded.length > 4 ? "…" : "");

  return (
    <div className="fm" data-line={line}>
      {title && <div className="fm-title">{title}</div>}
      {lead && <p className="fm-lead">{lead}</p>}
      {rows.length > 0 && (
        <dl className="fm-rows">
          {rows.map(([k, v]) => (
            <div key={k} className="fm-kv">
              <dt>{k}</dt>
              <dd>{Array.isArray(v) ? <Tags list={v} /> : <Scalar v={v} />}</dd>
            </div>
          ))}
        </dl>
      )}
      {folded.length > 0 && (
        <details className="fm-fold">
          <summary>
            {tr("{0}: {1} {1|field|fields}", shown ? tr("More") : tr("Metadata"), folded.length)}<span className="fm-keys"> · {preview}</span>
          </summary>
          <Tree v={Object.fromEntries(folded)} />
        </details>
      )}
    </div>
  );
});
