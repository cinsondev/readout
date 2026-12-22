/**
 * 正文链接的悬停预览卡。
 *
 * 文档之间互相引用很密，「点进去看一眼再退回来」要切两次标签、丢一次阅读位置。
 * 悬停 400ms 弹一张卡：标题、路径、更新时间和开头几段，够判断「是不是我要的那篇」。
 *
 * 只认带 `data-doc-pid` / `data-doc-rel` 的链接 —— Renderer 只给确定存在于本工程的文档打这两个属性，
 * 失效链接、跨挂载点链接没有可靠的读取目标，不预览。事件委托在容器上，正文重渲染不用重新挂监听。
 *
 * 入参只有容器元素，不依赖 ContentPane 的内部状态，因此能单独挂到任何一块渲染过的 markdown 上。
 */
import { tr } from "../i18n";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { FileText, PanelTopOpen } from "lucide-react";
import { ICON_MD, ICON_SM } from "../ui/iconSize";

import { api, errText } from "../api";
import { excerptOf, type Excerpt } from "../lib/excerpt";
import { absTime, relTime } from "../lib/format";
import { safeDecode } from "../lib/path";
import { useStore } from "../store";
import type { DocContent } from "../types";

import "./LinkPreview.css";
import { kbd } from "../lib/keys";

/** 悬停多久才弹：再短，鼠标划过一段带链接的文字就会一路闪卡片 */
const OPEN_DELAY = 400;
/** 离开链接 / 卡片后的宽限：鼠标从链接挪到卡片上要穿过中间那道缝 */
const CLOSE_GRACE = 150;
/** 缓存的篇数上限。按最近使用淘汰，几十篇的原文占不了多少内存 */
const CACHE_MAX = 40;
const GAP = 6;
const EDGE = 8;

const LINK_SEL = "a[data-doc-pid][data-doc-rel]";

/** 原文缓存，键 `projectId:rel`。模块级而不是组件内：切文档时组件不卸载也不该丢 */
const cache = new Map<string, DocContent>();

/**
 * 读目标文档。命中缓存时先问一次 mtime（一次 stat），没变就直接用 ——
 * 来回悬停同一个链接是常态，每次都整篇读太浪费；变了才重读，预览不会是旧的。
 */
async function load(pid: string, rel: string): Promise<DocContent> {
  const key = `${pid}:${rel}`;
  const hit = cache.get(key);
  if (hit) {
    const m = await api.docMtime(pid, rel).catch(() => -1);
    if (m === hit.mtime) {
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    }
  }
  const doc = await api.docRead(pid, rel);
  cache.delete(key);
  cache.set(key, doc);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return doc;
}

type LoadState =
  | { kind: "loading" }
  | { kind: "ok"; doc: DocContent; ex: Excerpt }
  | { kind: "error"; msg: string };

interface Card {
  seq: number;
  a: HTMLAnchorElement;
  pid: string;
  rel: string;
  hash: string;
  /** 悬停时的指针位置：链接折行时，卡片贴着指针所在的那一行 */
  x: number;
  y: number;
  state: LoadState;
}

interface Props {
  /** 渲染后的 markdown 根节点，只预览它里面的链接 */
  container: HTMLElement | null;
  /** 正文换了（切文档 / 外部改动重读）：旧链接已从 DOM 上摘掉，卡片要收起 */
  deps?: unknown;
}

export function LinkPreview({ container, deps }: Props) {
  const openDoc = useStore((s) => s.openDoc);
  const [card, setCard] = useState<Card | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  // 计时器与「正在悬停哪个链接」都放 ref：它们变化不该引起重渲染
  const openTimer = useRef(0);
  const closeTimer = useRef(0);
  const seq = useRef(0);
  /** 已经开始等待 / 加载、但可能还没显示的那一张 */
  const pending = useRef<Card | null>(null);
  const shown = useRef<Card | null>(null);
  shown.current = card;

  const cancelOpen = () => {
    window.clearTimeout(openTimer.current);
    openTimer.current = 0;
  };
  const cancelClose = () => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = 0;
  };
  const close = useCallback(() => {
    cancelOpen();
    cancelClose();
    pending.current = null;
    setCard(null);
    setPos(null);
  }, []);
  // 宽限到期只收起正显示的那张，不动 pending：鼠标可能正从链接 A 挪到链接 B，B 的计时得留着
  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = 0;
      setCard(null);
      setPos(null);
    }, CLOSE_GRACE);
  }, []);

  // 换了正文或容器：旧链接都不在了
  useEffect(() => close, [container, deps, close]);

  // 悬停判定：委托在容器上
  useEffect(() => {
    if (!container) return;
    const onOver = (e: MouseEvent) => {
      // 按着键划过来的是在拖选区，不是在看链接
      if (e.buttons) return;
      const a = (e.target as Element).closest<HTMLAnchorElement>(LINK_SEL);
      if (!a || !container.contains(a)) return;
      // 回到正开着的那张卡的链接上：只取消关闭
      if (shown.current?.a === a) {
        cancelClose();
        return;
      }
      if (pending.current?.a === a) return;
      if (hasSelection()) return;

      cancelOpen();
      const pid = a.dataset.docPid!;
      const rel = a.dataset.docRel!;
      const href = a.getAttribute("href") ?? "";
      const i = href.indexOf("#");
      const next: Card = {
        seq: ++seq.current,
        a,
        pid,
        rel,
        hash: i >= 0 ? href.slice(i + 1) : "",
        x: e.clientX,
        y: e.clientY,
        state: { kind: "loading" },
      };
      pending.current = next;
      // 等待的同时就去读：本地读一篇只要几毫秒，到点弹出时多半已经就绪，不闪「读取中」
      void load(pid, rel)
        .then(
          (doc): LoadState => ({ kind: "ok", doc, ex: excerptOf(doc.text, next.hash, doc.title) }),
          (err): LoadState => ({ kind: "error", msg: errText(err) }),
        )
        .then((state) => {
          if (pending.current?.seq === next.seq) pending.current = { ...pending.current, state };
          setCard((c) => (c && c.seq === next.seq ? { ...c, state } : c));
        });
      openTimer.current = window.setTimeout(() => {
        openTimer.current = 0;
        const p = pending.current;
        // 等待期间开始划词了：此时弹卡会盖住划词工具条
        if (!p || p.seq !== next.seq || hasSelection() || !p.a.isConnected) return;
        cancelClose();
        // 交接给 card：之后的加载结果按 seq 直接写进 card，pending 留着会挡住「收起后再悬停同一个链接」
        pending.current = null;
        setCard(p);
      }, OPEN_DELAY);
    };
    const onMove = (e: MouseEvent) => {
      // 指针在链接内挪动：卡片还没弹时跟着记位置，折行链接才能贴对那一行
      const p = pending.current;
      if (p && !shown.current && p.a.contains(e.target as Node)) {
        p.x = e.clientX;
        p.y = e.clientY;
      }
    };
    const onOut = (e: MouseEvent) => {
      const a = (e.target as Element).closest<HTMLAnchorElement>(LINK_SEL);
      if (!a) return;
      // 在链接内部的子元素之间移动（<strong>、<code>）不算离开
      if (e.relatedTarget instanceof Node && a.contains(e.relatedTarget)) return;
      if (pending.current?.a === a && !shown.current) {
        cancelOpen();
        pending.current = null;
      }
      if (shown.current?.a === a) scheduleClose();
    };
    container.addEventListener("mouseover", onOver);
    container.addEventListener("mousemove", onMove);
    container.addEventListener("mouseout", onOut);
    return () => {
      container.removeEventListener("mouseover", onOver);
      container.removeEventListener("mousemove", onMove);
      container.removeEventListener("mouseout", onOut);
    };
  }, [container, scheduleClose]);

  // 收起的时机：按下鼠标（点链接导航、开始划词）、滚动、Esc、窗口失焦或改尺寸。
  // 都在捕获阶段听：正文的点击处理器会切文档，等冒泡上来卡片已经指着一篇旧的了
  useEffect(() => {
    const inCard = (t: EventTarget | null) => t instanceof Node && !!boxRef.current?.contains(t);
    const onDown = (e: MouseEvent) => {
      if (!inCard(e.target)) close();
    };
    const onScroll = (e: Event) => {
      if (shown.current || pending.current) {
        if (!inCard(e.target)) close();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !shown.current) return;
      // 只收卡片：同一下 Esc 不该顺带关掉查找条或弹框
      e.stopPropagation();
      close();
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      cancelOpen();
      cancelClose();
    };
  }, [close]);

  // 定位：内容变了（读取中 → 摘录）高度会变，每次都量一遍
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!card || !box) return;
    if (!card.a.isConnected) {
      close();
      return;
    }
    const body = box.querySelector(".lp-body");
    body?.toggleAttribute("data-clip", body.scrollHeight > body.clientHeight + 1);
    const r = pickRect(card.a, card.x, card.y);
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.min(Math.max(EDGE, r.left), vw - w - EDGE);
    const below = r.bottom + GAP;
    const roomBelow = vh - EDGE - below;
    const roomAbove = r.top - GAP - EDGE;
    // 下方放得下就放下方；都放不下时挑空间大的一侧，卡片自己的 max-height 兜底
    const above = h > roomBelow && roomAbove > roomBelow;
    const top = above ? Math.max(EDGE, r.top - GAP - h) : below;
    setPos((p) =>
      p && p.left === left && p.top === top && p.above === above ? p : { left, top, above },
    );
  }, [card, close]);

  if (!card) return null;

  const open = (pin: boolean) => {
    const st = card.state;
    const title = st.kind === "ok" ? st.doc.title : undefined;
    // 链接带锚点且命中了章节：打开后直接落到那一节（与搜索结果同一条跳转通道）
    const jump = st.kind === "ok" && st.ex.line > 0 ? { line: st.ex.line, query: "" } : undefined;
    close();
    openDoc(card.pid, card.rel, { pin, title, jump });
  };

  const st = card.state;
  const name = card.rel.split("/").pop() ?? card.rel;
  return (
    <div
      ref={boxRef}
      className={`lp${pos ? " on" : ""}${pos?.above ? " above" : ""}`}
      style={pos ? { left: pos.left, top: pos.top } : undefined}
      role="tooltip"
      onMouseEnter={cancelClose}
      onMouseLeave={scheduleClose}
    >
      <div className="lp-head">
        <FileText size={ICON_MD} className="lp-icon" />
        <button
          className="lp-title"
          onClick={() => open(false)}
          disabled={st.kind === "error"}
          title={tr("Open")}
        >
          {st.kind === "ok" ? st.doc.title : name}
        </button>
      </div>
      <div className="lp-meta">
        <span className="lp-path" title={card.rel}>
          {card.rel}
        </span>
        {st.kind === "ok" && st.doc.mtime > 0 && (
          <span className="lp-time" title={absTime(st.doc.mtime)}>
            {relTime(st.doc.mtime)}
          </span>
        )}
      </div>
      {st.kind === "loading" && <div className="lp-hint">{tr("Reading…")}</div>}
      {st.kind === "error" && <div className="lp-hint lp-err">{tr("Could not read the document: {0}", st.msg)}</div>}
      {st.kind === "ok" && (
        <>
          {st.ex.section && <div className="lp-sec"># {st.ex.section}</div>}
          {card.hash && !st.ex.section && (
            <div className="lp-sec lp-sec-miss">{tr("Section “{0}” not found, showing the beginning", safeDecode(card.hash))}</div>
          )}
          {st.ex.paras.length > 0 ? (
            <div className="lp-body">
              {st.ex.paras.map((p, i) => (
                <p key={i}>{p}</p>
              ))}
            </div>
          ) : (
            <div className="lp-hint">{tr("This document has no text to preview")}</div>
          )}
        </>
      )}
      {/* 读不出来的文档点进去也只是同一句报错，不给入口 */}
      {st.kind !== "error" && (
        <div className="lp-foot">
          <button className="lp-btn" onClick={() => open(false)}>
            {tr("Open")}
          </button>
          <button className="lp-btn" onClick={() => open(true)} title={kbd(tr("Open in a pinned tab instead of the preview tab (same as ⌘+click)"))}>
            <PanelTopOpen size={ICON_SM} />
            {tr("Open in new tab")}
          </button>
        </div>
      )}
    </div>
  );
}

function hasSelection(): boolean {
  const sel = window.getSelection();
  return !!sel && !sel.isCollapsed;
}

/** 链接折行时有多个矩形：取离指针最近的那一行，卡片才不会贴在另一行底下。 */
function pickRect(a: Element, x: number, y: number): DOMRect {
  const rects = Array.from(a.getClientRects());
  if (rects.length === 0) return a.getBoundingClientRect();
  let best = rects[0];
  let bestD = Infinity;
  for (const r of rects) {
    const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
    const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = r;
    }
  }
  return best;
}
