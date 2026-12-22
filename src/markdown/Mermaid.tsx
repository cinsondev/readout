/**
 * mermaid 图表。
 *
 * mermaid 会自行改写 DOM，与 React 的 diff 天然冲突，所以约定：
 * 渲染进一个 React 不管的 div（只用 ref + innerHTML），
 * 代码或主题变化时整体重绘。主题必须在 render 前 initialize —— mermaid 的
 * 主题是初始化期决定的，切暗色后不重新初始化会得到亮色的图。
 *
 * 正文宽度有限，宽图会被等比缩到看不清字，所以每张图都能全屏查看：悬停出工具条，
 * 或直接双击图。工具条只在悬停时出现 —— 图是拿来读的，常驻按钮会压在图的右上角。
 */
import { tr } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { Check, Copy, Image, Maximize2 } from "lucide-react";
import { ICON_SM } from "../ui/iconSize";

import { api, errText } from "../api";
import { useStore, type DiagramItem } from "../store";
import { copyMermaidImage, renderMermaid } from "./mermaidRender";

/** 正文里每张图的源码。挂在 DOM 上而不是 store 里：查看器按正文顺序收集，DOM 顺序就是真源。 */
const codeOf = new WeakMap<Element, string>();

/** 收集 el 所在正文里的全部图表，以及 el 是第几张。章节取每张图之前最近的标题。 */
function collectDiagrams(el: Element): { items: DiagramItem[]; index: number } {
  const root = el.closest(".markdown-body") ?? document;
  const items: DiagramItem[] = [];
  let index = 0;
  let section = "";
  root.querySelectorAll("h1, h2, h3, h4, h5, h6, .mm").forEach((n) => {
    if (!n.classList.contains("mm")) {
      section = n.textContent?.trim() ?? "";
      return;
    }
    const code = codeOf.get(n);
    if (code === undefined) return;
    if (n === el) index = items.length;
    items.push({ code, section });
  });
  return { items, index };
}

/** 正文里第 index 张图的元素，与 collectDiagrams 同一套选择规则。 */
export function diagramAt(index: number): Element | null {
  const all = [...document.querySelectorAll(".markdown-body .mm")].filter((n) => codeOf.has(n));
  return all[index] ?? null;
}

export function Mermaid({ code }: { code: string }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  const dark = useStore((s) => s.dark);
  const setDiagramView = useStore((s) => s.setDiagramView);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    renderMermaid(code, { dark })
      .then((svg) => {
        if (alive && ref.current) ref.current.innerHTML = svg;
      })
      .catch((e) => {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
  }, [code, dark]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    codeOf.set(el, code);
  }, [code, error]);

  const openViewer = () => {
    if (wrapRef.current) setDiagramView(collectDiagrams(wrapRef.current));
  };

  if (error) {
    return (
      <div className="mermaid-error">
        <div className="mermaid-error-title">{tr("Diagram syntax error")}</div>
        <pre>{error}</pre>
        <details>
          <summary>{tr("Source")}</summary>
          <pre>{code}</pre>
        </details>
      </div>
    );
  }
  return (
    <div className="mm" ref={wrapRef}>
      <div
        className="mermaid-box"
        ref={ref}
        onDoubleClick={openViewer}
        // 双击会顺手选中一个词，选区工具条随之冒出来；阻止第二下按下时的默认选词
        onMouseDown={(e) => e.detail > 1 && e.preventDefault()}
      />
      <div className="mm-actions">
        <DiagramActions code={code} />
        <button className="dg-btn" onClick={openViewer} title={tr("View full screen (or double-click the diagram)")}>
          <Maximize2 size={ICON_SM} />
        </button>
      </div>
    </div>
  );
}

/** 复制源码 / 复制为图片。正文悬停工具条与全屏查看器共用，反馈都是图标短暂变成对勾。 */
export function DiagramActions({ code, size = ICON_SM }: { code: string; size?: number }) {
  const notify = useStore((s) => s.notify);
  const [done, setDone] = useState<"code" | "image" | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef(0);

  useEffect(() => () => clearTimeout(timer.current), []);

  const flash = (what: "code" | "image") => {
    setDone(what);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setDone(null), 1400);
  };

  const copyCode = () =>
    api
      .clipboardWrite(code)
      .then(() => flash("code"))
      .catch((e) => notify(errText(e)));

  const copyImage = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await copyMermaidImage(code);
      flash("image");
    } catch (e) {
      console.error("[readout] failed to copy diagram as image", e);
      notify(tr("Could not copy the image: {0}", errText(e)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button className="dg-btn" onClick={() => void copyCode()} title={tr("Copy Mermaid source")}>
        {done === "code" ? <Check size={size} /> : <Copy size={size} />}
      </button>
      <button
        className={`dg-btn${busy ? " busy" : ""}`}
        onClick={() => void copyImage()}
        title={tr("Copy as image (light, white background; paste into chats or documents)")}
      >
        {done === "image" ? <Check size={size} /> : <Image size={size} />}
      </button>
    </>
  );
}
