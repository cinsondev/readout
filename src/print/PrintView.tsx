/**
 * 打印窗口：导出 PDF 时 Rust 开一个不显示的窗口，整页只渲染这一篇。
 *
 * 与正文共用同一个 Renderer —— 什么算标题、代码怎么上色、表格怎么折行只有一套规则；
 * 差别全在这一层：固定亮色、长代码块全展开、链接转纯文本、高亮画成真元素，界面上的按钮一概不要。
 *
 * 「什么时候可以印」靠轮询判断：代码高亮、mermaid、图片、跨工程图片的解析都是异步的，
 * 各有各的完成信号，挨个接线不如看 DOM 是否还缺东西；连续几拍都不缺才算稳住，
 * 免得某个组件在两拍之间才开始它的异步活。
 * 拍子由 Rust 打（定时注入 `__readoutPrintTick`），不用 setTimeout —— 隐藏窗口里的定时器
 * 几秒后就被节流到停摆，理由见 `export/mod.rs`。
 */
import { useEffect, useRef, useState } from "react";

import { api, errText } from "../api";
import { highlighterBusy, initHighlighter } from "../markdown/highlighter";
import { Renderer } from "../markdown/Renderer";
import { useStore } from "../store";
import type { Mark, PrintSpec } from "../types";
import { wrapMarks } from "./printMarks";

import "./print.css";

/** 连续多少拍没有待办才算稳住。 */
const STABLE_POLLS = 3;
/** 最多等这么久，过了就照现状印 —— 一张加载不出来的外链图不该让整篇导不出来。Rust 那边等 45 秒。 */
const SETTLE_CAP_MS = 30_000;

export function PrintView({ spec }: { spec: PrintSpec }) {
  const [text, setText] = useState<string | null>(null);
  const marks = useRef<Mark[]>([]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const reported = useRef(false);

  const report = (error: string | null) => {
    if (reported.current) return;
    reported.current = true;
    void api.printReady(error);
  };

  useEffect(() => {
    const html = document.documentElement;
    // 纸是白的：不论主窗口此刻是明是暗，导出一律亮色。mermaid 读 store 的 dark 决定配色
    html.dataset.theme = "light";
    html.classList.add("print-mode");
    useStore.setState({ dark: false });
    // PDF 的标题元数据取自页面标题
    document.title = spec.title;
    void initHighlighter().catch(() => {});

    let alive = true;
    const read = spec.memory
      ? api.memoryRead(spec.projectId, spec.rel).then((d) => d.text)
      : api.docRead(spec.projectId, spec.rel).then((d) => d.text);
    Promise.all([read, spec.memory ? null : api.configGet()])
      .then(([body, config]) => {
        if (!alive) return;
        const list = config?.uiState.marksByDoc?.[spec.projectId] ?? [];
        marks.current = list.find(([rel]) => rel === spec.rel)?.[1] ?? [];
        setText(body);
      })
      .catch((e) => report(errText(e)));
    return () => {
      alive = false;
    };
  }, [spec]);

  useEffect(() => {
    const root = bodyRef.current;
    if (text === null || !root) return;
    let alive = true;
    // 两次等待共用一个期限：各等各的会叠出 60 秒，超过 Rust 那边的 45 秒，结果是整篇导不出来
    const deadline = Date.now() + SETTLE_CAP_MS;
    void (async () => {
      await settle(root, deadline);
      if (!alive) return;
      // 折叠块（原生 <details>、front matter 的长字段）在纸上点不开，全部摊开
      root.querySelectorAll("details").forEach((d) => (d.open = true));
      hangCodeLines(root);
      wrapMarks(root, marks.current);
      // 摊开后版面变了，图片、图表可能刚进入布局，再等它稳一次
      await settle(root, deadline);
      if (alive) report(null);
    })();
    return () => {
      alive = false;
    };
  }, [text]);

  if (text === null) return null;
  const mem = spec.memory ? { projectId: spec.projectId, key: spec.rel } : null;
  return (
    <article className="pv">
      <div className="markdown-body" ref={bodyRef}>
        {/* 记忆没有自己的 H1，标题与描述在记忆视图里是页头给的，这里照样补上 */}
        {spec.memory && <h1>{spec.title}</h1>}
        {spec.memory && spec.description && <p className="pv-desc">{spec.description}</p>}
        <Renderer
          text={text}
          memory={mem}
          doc={{ projectId: spec.projectId, rel: spec.rel }}
          print
        />
      </div>
    </article>
  );
}

/**
 * 代码行折行后的续行缩进 = 本行行首空白 + 2 格。固定缩进对付不了深层嵌套的代码：
 * 续行会落在本行代码的左边，看着像新起的一行。等宽字体下 1 个空格 = 1ch，制表符按 tab-size 2 算。
 */
function hangCodeLines(root: HTMLElement) {
  for (const line of root.querySelectorAll<HTMLElement>(".cb-body .line")) {
    const lead = /^[ \t]*/.exec(line.textContent ?? "")?.[0] ?? "";
    const cols = [...lead].reduce((n, c) => n + (c === "\t" ? 2 : 1), 0);
    if (cols) line.style.setProperty("--hang", `${cols + 2}ch`);
  }
}

/** 等着 Rust 下一次来催的回调。 */
let waiters: (() => void)[] = [];

/** 下一拍。第一次调用时把 `__readoutPrintTick` 挂到 window 上，主窗口不会走到这里。 */
function nextTick(): Promise<void> {
  const w = window as { __readoutPrintTick?: () => void };
  w.__readoutPrintTick ??= () => {
    const due = waiters;
    waiters = [];
    due.forEach((f) => f());
  };
  return new Promise((r) => waiters.push(r));
}

/** 等到正文里的异步内容都就位（或到了期限）。 */
async function settle(root: HTMLElement, deadline: number): Promise<void> {
  await document.fonts?.ready;
  let quiet = 0;
  while (quiet < STABLE_POLLS && Date.now() < deadline) {
    await nextTick();
    quiet = pending(root) ? 0 : quiet + 1;
  }
}

/** 正文里还有没就位的东西吗。 */
function pending(root: HTMLElement): boolean {
  // 高亮器没初始化完、或有语言还在加载：代码块此刻是纯文本
  if (highlighterBusy()) return true;
  // 越出挂载点、写成绝对路径的图片还在问 Rust 它落在哪个工程
  if (root.querySelector(".md-img-pending")) return true;
  // mermaid 渲染进 React 不管的空盒子，有内容才算画完（语法错的会换成 .mermaid-error，不在此列）
  for (const box of root.querySelectorAll(".mm .mermaid-box")) {
    if (!box.firstElementChild) return true;
  }
  for (const img of root.querySelectorAll("img")) {
    // 正文里的图是懒加载的，隐藏窗口里它们永远「不在视口内」，得改成立即加载
    if (img.loading === "lazy") img.loading = "eager";
    if (!img.complete) return true;
  }
  return false;
}
