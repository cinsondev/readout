/**
 * 栏 3：正文。文档元信息头 + 正文 + 右侧章节目录 + 页内查找条。
 *
 * 显示的永远是当前标签那一篇；只渲染这一篇而不是每个标签各挂一份 DOM ——
 * mermaid / 代码高亮很重，十几个标签全挂着内存吃不消，切回来靠 scrollMemo 落回原处。
 *
 * 三件与「读」直接相关的事都在这里收口：
 *   * **阅读位置**：切走时记下滚动位置，切回来（含切标签、重启）落回原处。
 *   * **定位**：搜索结果带行号进来时，滚到那一行并把关键词交给查找条高亮。
 *   * **新鲜度**：头部显示修改时间；被外部改动并原地重读后短暂提示一下，
 *     否则用户对着一篇悄悄变了的文档毫无察觉。
 */
import { tr } from "../i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Clock,
  Copy,
  Eye,
  FileDown,
  FolderPlus,
  FolderSearch,
  LoaderCircle,
  PencilLine,
  RefreshCw,
  RotateCw,
  Search,
  TableOfContents,
  X,
} from "lucide-react";
import { ICON_LG, ICON_SM } from "../ui/iconSize";

import { api, errText } from "../api";
import { revealFolded } from "../lib/fold";
import { absTime, relTime } from "../lib/format";
import { marksMemo, paintMarks, clearMarks, markAt, revealMark } from "../lib/marks";
import { readMemo } from "../lib/readState";
import { scrollMemo } from "../lib/scrollMemo";
import { Renderer } from "../markdown/Renderer";
import { activeTabOf, tabKey, useStore } from "../store";
import { FindBar } from "./FindBar";
import { HighlightBar } from "../components/HighlightBar";
import { LinkPreview } from "../components/LinkPreview";
import { NoteBubble } from "../components/NoteBubble";
import { SidePanel } from "./SidePanel";
import { useTocPanel } from "./useTocPanel";
import { Welcome } from "./Welcome";
import type { Mark } from "../types";

import "./ContentPane.css";
import { kbd, FILE_MANAGER } from "../lib/keys";

/** 恢复滚动位置的重试节奏：代码高亮 / 图片 / mermaid 会陆续把内容撑高。 */
const SETTLE_DELAYS = [0, 120, 350, 800];

/** 正文打开期间多久问一次 mtime。一次 stat 的代价可以忽略，3 秒足够跟上编辑器保存。 */
const POLL_MS = 3000;

/** 滚过几屏才出「回到顶部」：一屏多一点时按钮比内容还碍眼，手动滚回去也不费事 */
const TOP_BTN_SCREENS = 1.5;

export function ContentPane() {
  // 逐个字段订阅而不是订阅标签对象：改标题、转正都会换掉标签对象，正文不该为此重渲染
  const projectId = useStore((s) => activeTabOf(s)?.projectId ?? null);
  const rel = useStore((s) => activeTabOf(s)?.rel ?? null);
  const preview = useStore((s) => activeTabOf(s)?.preview ?? false);
  // 临时查看（系统「打开方式」进来、不属于任何工程）的文档所在目录
  const externalDir = useStore((s) => activeTabOf(s)?.externalDir ?? null);
  const mountExternal = useStore((s) => s.mountExternal);
  const pinTab = useStore((s) => s.pinTab);
  const closeTab = useStore((s) => s.closeTab);
  const contentWidth = useStore((s) => s.config?.settings.contentWidth ?? 860);
  const tocW = useStore((s) => s.tocW);
  const contentTick = useStore((s) => s.contentTick);
  const fontSize = useStore((s) => s.config?.settings.fontSize ?? 15);
  const editor = useStore((s) => s.config?.settings.editor ?? "");
  const jump = useStore((s) => s.pendingJump);
  const setFindOpen = useStore((s) => s.setFindOpen);
  const openInEditor = useStore((s) => s.openInEditor);
  const reloadContent = useStore((s) => s.reloadContent);
  const exportPdf = useStore((s) => s.exportPdf);
  const exporting = useStore((s) => s.exporting);
  const notify = useStore((s) => s.notify);

  const [text, setText] = useState<string | null>(null);
  /** text 属于哪篇（tabKey）。换文档时旧正文会留到新的读回来，跳转得认准是目标那篇 */
  const [textKey, setTextKey] = useState<string | null>(null);
  const [mtime, setMtime] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  /** 刚刚因外部改动重读过：头部亮一下「已同步」。 */
  const [synced, setSynced] = useState(false);
  const [percent, setPercent] = useState(0);
  /** 已经离顶部够远：显示「回到顶部」 */
  const [farDown, setFarDown] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  /** 上一次渲染的文档，用来区分「换了文档」和「同一篇被外部改动」 */
  const lastDoc = useRef<{ pid: string; rel: string; transient: boolean } | null>(null);
  const [bodyEl, setBodyEl] = useState<HTMLElement | null>(null);
  const bodyRef = useCallback((el: HTMLDivElement | null) => setBodyEl(el), []);
  /** 已处理过的跳转 token；同一次跳转不能在重渲染时反复执行 */
  const consumedJump = useRef(0);
  const [anchorEl, setAnchorEl] = useState<Element | null>(null);
  /** 轮询发现文件在外部改了 → 自增，触发一次保留滚动位置的重读 */
  const [externalSeq, setExternalSeq] = useState(0);
  /** 点已有高亮时,正在编辑批注的那条 mark */
  const [activeMark, setActiveMark] = useState<Mark | null>(null);
  const closeBubble = useCallback(() => setActiveMark(null), []);
  /** 这篇里找不到原文、没画出来的高亮条数：悄悄不画等于让用户以为批注丢了 */
  const [staleCount, setStaleCount] = useState(0);
  /** 鼠标正停在某条高亮上：换成手形光标，提示可点 */
  const [overMark, setOverMark] = useState(false);
  // 右侧面板此刻是否出现：专注模式 / 明确收起 / 短文自动收起，见 useTocPanel
  const toc = useTocPanel({ container: bodyEl, deps: text, projectId, rel });
  /** 目录开关能否常驻：正文右侧留白放得下它才常驻，否则它会压在正文字上（见 ContentPane.css） */
  const [tocPin, setTocPin] = useState(false);
  const tocBlockRef = useRef<HTMLDivElement>(null);
  const hasDoc = !!projectId && !!rel;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // 量实际的内边距、滚动条与按钮宽度，而不是抄 CSS 里的数：那边调了尺寸这里不会跟着错
    const measure = () => {
      const cs = getComputedStyle(el);
      const padL = parseFloat(cs.paddingLeft) || 0;
      const padR = parseFloat(cs.paddingRight) || 0;
      const box = el.clientWidth - padL - padR;
      const column = Math.min(contentWidth, box);
      // 正文列右沿到正文栏右边框的距离：滚动条 + 右内边距 + 居中剩下的一半
      const gutter = el.offsetWidth - el.clientWidth + padR + (box - column) / 2;
      // 按钮占的是「右偏移 16px + 自身宽度」，再留 8px 不贴着字
      const need = 16 + (tocBlockRef.current?.offsetWidth ?? 34) + 8;
      const pin = gutter >= need;
      setTocPin((cur) => (cur === pin ? cur : pin));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [contentWidth, hasDoc]);

  // 滚动位置：内存立即记、落盘去抖。临时查看的文档只记内存 ——
  // 它的 id 退出即失效，落盘只会往配置里堆垃圾，但切标签回来还得落回原处。
  const transient = externalDir !== null;
  const docKey = tabKey(projectId ?? "", rel ?? "");
  // 切标签时进度归零:上一篇读到 80% 不该让新开的内容显示「已读 80%」
  useEffect(() => {
    setPercent(0);
    setFarDown(false);
  }, [docKey]);
  // 切文档或正文被外部改动重读时收起批注气泡：旧 mark 的 line/note 不属于新内容,
  // 留着会把批注写错地方
  useEffect(() => setActiveMark(null), [docKey, text]);
  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !projectId || !rel) return;
    scrollMemo.set(projectId, rel, el.scrollTop, !transient);
    const max = el.scrollHeight - el.clientHeight;
    const percent = max > 0 ? Math.min(100, Math.round((el.scrollTop / max) * 100)) : 0;
    setPercent(percent);
    const far = el.scrollTop > el.clientHeight * TOP_BTN_SCREENS;
    setFarDown((cur) => (cur === far ? cur : far));
    // 临时查看的文档不写阅读状态:它的 id 退出即失效,落盘只会往配置里堆垃圾
    if (!transient) {
      if (percent >= 95) readMemo.update(projectId, rel, "done", 100);
      else readMemo.update(projectId, rel, "reading", percent);
    }
  }, [projectId, rel, transient]);

  // 回到顶部。用 scrollTo 而不是改 scrollTop 是为了平滑；这是程序滚动，不触发 wheel，
  // 预览标签不会因此转正 —— 「回到开头」不等于「决定留着这篇」
  const scrollTop = useCallback(() => {
    scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  // ⌘↑ 回到顶部：macOS 文本视图的惯例。焦点在输入框里时 ⌘↑ 是「光标到开头」，不抢
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowUp" || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      scrollTop();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [scrollTop]);

  async function copyPath() {
    if (!projectId || !rel) return;
    try {
      await api.copyAbsPath(projectId, rel);
      // 工具栏只在悬停时出现，按钮上换对勾容易错过，用 toast 回执
      notify(tr("Path copied"));
    } catch (e) {
      notify(errText(e));
    }
  }

  useEffect(() => {
    if (!projectId || !rel) {
      setText(null);
      setError(null);
      return;
    }
    let alive = true;
    setLoading(true);
    setError(null);

    const switched = lastDoc.current?.pid !== projectId || lastDoc.current?.rel !== rel;
    const keepTop = switched ? 0 : (scrollRef.current?.scrollTop ?? 0);
    // 有待执行的跳转就别恢复旧位置了，跳转会自己定位
    const pj = useStore.getState().pendingJump;
    const hasJump = !!pj && pj.token !== consumedJump.current;
    const restoreTop = switched ? scrollMemo.get(projectId, rel) : keepTop;

    api
      .docRead(projectId, rel)
      .then((doc) => {
        if (!alive) return;
        setText(doc.text);
        setTextKey(tabKey(projectId, rel));
        if (!transient) readMemo.update(projectId, rel, "reading", 0);
        setMtime(doc.mtime);
        setLoading(false);
        // 标签名以正文算出的标题为准：从链接、「打开方式」进来时调用方手里只有文件名
        useStore.getState().setTabTitle(tabKey(projectId, rel), doc.title);
        if (!switched && (contentTick > 0 || externalSeq > 0)) {
          setSynced(true);
          setTimeout(() => setSynced(false), 2600);
        }
        lastDoc.current = { pid: projectId, rel, transient };
        if (hasJump && switched) return;
        settleScroll(scrollRef.current, restoreTop);
      })
      .catch((e) => {
        if (!alive) return;
        setError(errText(e));
        setText(null);
        setLoading(false);
      });

    return () => {
      alive = false;
      // 切走前把当前位置写盘，去抖那 600ms 不能等
      // eslint-disable-next-line react-hooks/exhaustive-deps -- 要的就是清理那一刻的滚动容器，不是 effect 开始时的
      const el = scrollRef.current;
      if (el && lastDoc.current) {
        const last = lastDoc.current;
        scrollMemo.set(last.pid, last.rel, el.scrollTop, !last.transient);
        if (!last.transient) scrollMemo.flush(last.pid, last.rel);
      }
    };
  }, [projectId, rel, contentTick, externalSeq, transient]);

  // 外部改动的发现：没有文件监听，正文打开期间每几秒问一次 mtime，变了才重读。
  // 窗口不可见时不问；重新获焦时立刻问一次，切回来就是新的。
  useEffect(() => {
    if (!projectId || !rel || text === null) return;
    let alive = true;
    const check = () => {
      if (document.visibilityState !== "visible") return;
      api
        .docMtime(projectId, rel)
        .then((m) => {
          if (alive && m > 0 && m !== mtime) setExternalSeq((n) => n + 1);
        })
        .catch(() => {
          /* 文件可能刚被删掉或改名，清单重扫时会处理 */
        });
    };
    const timer = setInterval(check, POLL_MS);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [projectId, rel, mtime, text]);

  // 搜索结果带来的跳转：正文 DOM 就位后滚到命中行，并把关键词交给查找条。
  useEffect(() => {
    if (!jump || !bodyEl || text === null) return;
    // 还是上一篇的正文：此时定位会落在旧 DOM 上，查找条的锚点也跟着失效
    if (!projectId || !rel || textKey !== tabKey(projectId, rel)) return;
    if (jump.token === consumedJump.current) return;
    consumedJump.current = jump.token;
    // 标注搜索进来的：直接定位到那条高亮并闪一下。找不到（原文已变）再退到行号
    if (jump.markId && projectId && rel && scrollRef.current) {
      const mark = marksMemo.get(projectId, rel).find((m) => m.id === jump.markId);
      if (mark && revealMark(bodyEl, scrollRef.current, mark)) return;
    }
    const target = nearestLine(bodyEl, jump.line);
    setAnchorEl(target);
    // 目标行可能在折叠的长代码块里：先展开，再量位置
    if (target) revealFolded(target, jump.line);
    if (target && scrollRef.current) {
      const box = scrollRef.current.getBoundingClientRect();
      const top = scrollRef.current.scrollTop + target.getBoundingClientRect().top - box.top - 96;
      scrollRef.current.scrollTo({ top: Math.max(0, top) });
      flash(target);
    }
    if (jump.query) setFindOpen(true, jump.query);
  }, [jump, bodyEl, text, textKey, setFindOpen, projectId, rel]);

  // 高亮：正文 DOM 就位或正文变了就重画，卸载时清掉 registry 里的引用。
  // 增删改走工具条 / 气泡，它们改完内存直接重画，不经过这里 —— 本组件不为高亮变化重渲染。
  useEffect(() => {
    if (!bodyEl || !projectId || !rel || text === null) {
      setStaleCount(0);
      return;
    }
    setStaleCount(paintMarks(bodyEl, marksMemo.get(projectId, rel)).length);
    return () => clearMarks();
  }, [bodyEl, projectId, rel, text]);

  // 点已有高亮:命中即弹出批注气泡
  function onBodyClick(e: React.MouseEvent) {
    if (!bodyEl || !projectId || !rel) return;
    // 点的是链接：交给链接自己，不能一边跳转一边弹气泡
    if ((e.target as Element).closest("a")) return;
    // 拖完选区松手也会来一个 click，那是在选字不是在点高亮
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    const hit = markAt(bodyEl, marksMemo.get(projectId, rel), e.clientX, e.clientY);
    if (hit) setActiveMark(hit);
  }

  // 高亮本身是 Highlight API 画的伪元素，CSS 给不了 cursor，只能自己判断命中后换类名。
  // 一帧最多判一次：mousemove 太密，逐次做矩形命中没必要。
  const hoverRaf = useRef(0);
  function onBodyMouseMove(e: React.MouseEvent) {
    if (!bodyEl || !projectId || !rel || hoverRaf.current) return;
    const { clientX: x, clientY: y } = e;
    hoverRaf.current = requestAnimationFrame(() => {
      hoverRaf.current = 0;
      const hit = markAt(bodyEl, marksMemo.get(projectId, rel), x, y) !== null;
      setOverMark((cur) => (cur === hit ? cur : hit));
    });
  }

  function revealInFinder() {
    if (projectId && rel) api.revealInFinder(projectId, rel).catch((e) => notify(errText(e)));
  }

  if (!projectId || !rel) {
    return (
      <div className="cp">
        <Welcome />
      </div>
    );
  }

  return (
    <div className={`cp${loading ? " busy" : ""}`}>
      {externalDir && (
        <div className="cp-external" title={externalDir}>
          <Eye size={ICON_SM} />
          <span className="cp-external-text">
            {tr("Quick look · ")}<span className="cp-external-dir">{externalDir}</span>{tr(" · not mounted")}
          </span>
          <button className="cp-external-btn" onClick={() => void mountExternal()}>
            <FolderPlus size={ICON_SM} />
            {tr("Mount its folder")}
          </button>
        </div>
      )}
      {/* --toc-w 给悬浮工具栏、回到顶部、查找条（FindBar.css）算右偏移：面板没挂时为 0，
          它们就贴回正文右沿，不用各自再猜面板在不在 */}
      <div
        className="cp-main"
        style={{ "--toc-w": toc.visible ? `${tocW}px` : "0px" } as React.CSSProperties}
      >
        {/* 所有动作平铺、不收进「⋯」：一共六个，收起来省下的那点宽度换来的是每次多点一下、
            还得记住哪个藏在里面。目录开关单独成一块放最右，它管的是右边那一栏，
            正好落在面板左沿的上方 */}
        <div className={`cp-tools${tocPin ? " pin" : ""}`}>
          <div className="cp-toolbar">
            <button
              className="cp-tool-btn"
              onClick={() => setFindOpen(true)}
              title={kbd(tr("Find in page (⌘F)"))}
            >
              <Search size={ICON_LG} />
            </button>
            <ExportPdfButton busy={exporting} onClick={() => void exportPdf()} />
            <button className="cp-tool-btn" onClick={() => void copyPath()} title={tr("Copy path")}>
              <Copy size={ICON_LG} />
            </button>
            <button
              className="cp-tool-btn"
              onClick={openInEditor}
              title={editor ? tr("Open in {0} ({1})", editor, kbd("⌘E")) : kbd(tr("Open in the default app (⌘E)"))}
            >
              <PencilLine size={ICON_LG} />
            </button>
            <button className="cp-tool-btn" onClick={revealInFinder} title={tr("Show in {0}", FILE_MANAGER)}>
              <FolderSearch size={ICON_LG} />
            </button>
            <button className="cp-tool-btn" onClick={reloadContent} title={tr("Reload file")}>
              <RotateCw size={ICON_LG} />
            </button>
          </div>
          <div className="cp-toolbar cp-toc-block" ref={tocBlockRef}>
            <button
              className={`cp-tool-btn${toc.visible ? " on" : ""}`}
              onClick={toc.toggle}
              aria-pressed={toc.visible}
              title={kbd(toc.visible ? tr("Hide outline (⌥⌘B)") : tr("Show outline (⌥⌘B)"))}
            >
              <TableOfContents size={ICON_LG} />
            </button>
          </div>
        </div>
        <FindBar container={bodyEl} scroller={scrollRef.current} deps={text} anchor={anchorEl} />
        <HighlightBar
          bodyEl={bodyEl}
          projectId={projectId}
          rel={rel}
          transient={transient}
          source={text}
          onCreatedWithNote={setActiveMark}
        />
        <div
          className="cp-scroll"
          ref={scrollRef}
          onScroll={onScroll}
          // 用户自己往下读了，这篇就是要留着的：预览标签转正。
          // 只认滚轮而不是 scroll 事件 —— 恢复阅读位置的程序滚动不算「读」
          onWheel={preview ? () => pinTab(tabKey(projectId, rel)) : undefined}
        >
          {error ? (
            <div className="cp-error">
              <div>{error}</div>
              {/* 文件被删 / 改名后，恢复出来的标签点开就是这里，给一条直接的出路 */}
              <button className="cp-error-btn" onClick={() => closeTab(tabKey(projectId, rel))}>
                <X size={ICON_SM} />
                {tr("Close this tab")}
              </button>
            </div>
          ) : text === null ? (
            <div className="empty-hint">{tr("Reading…")}</div>
          ) : (
            <>
              <div className="cp-meta" style={{ "--content-max": `${contentWidth}px` } as React.CSSProperties}>
                <span className="cp-meta-item" title={absTime(mtime)}>
                  {/* 元信息行的小图标跟着 11.5px 的文字走，不取 iconSize 三档（下面的同步图标同理） */}
                  <Clock size={11} />
                  {tr("Updated {0}##content", relTime(mtime))}
                </span>
                <span className="cp-meta-item">{tr("{0} {0|word|words}", countChars(text))}</span>
                {percent > 0 && (
                  <span className="cp-meta-item cp-progress" title={`${percent}%`}>
                    {percent >= 95 ? tr("Finished") : tr("{0}% read", percent)}
                  </span>
                )}
                {staleCount > 0 && (
                  <span
                    className="cp-meta-item cp-stale"
                    title={tr("These highlights no longer match any text because the document changed. They are not drawn, but the data is kept")}
                  >
                    {tr("{0} {0|highlight|highlights} no longer {0|matches|match}", staleCount)}
                  </span>
                )}
                {synced && (
                  <span className="cp-meta-item cp-synced">
                    <RefreshCw size={11} />
                    {tr("Synced with changes on disk")}
                  </span>
                )}
              </div>
              <div
                className={`markdown-body${overMark ? " on-mark" : ""}`}
                ref={bodyRef}
                onClick={onBodyClick}
                onMouseMove={onBodyMouseMove}
                onMouseLeave={() => setOverMark(false)}
                style={
                  {
                    "--content-max": `${contentWidth}px`,
                    "--content-font": `${fontSize}px`,
                  } as React.CSSProperties
                }
              >
                <Renderer text={text} />
              </div>
            </>
          )}
        </div>
        <LinkPreview container={bodyEl} deps={text} />
        <button
          className={`cp-top${farDown ? " on" : ""}`}
          onClick={scrollTop}
          tabIndex={farDown ? 0 : -1}
          aria-hidden={!farDown}
          title={tr("{0} · {1}% read", kbd(tr("Back to top (⌘↑)")), percent)}
        >
          {/* 外圈是阅读进度：滚到很深处时元信息头里的「已读」看不见了，这里顺带补上 */}
          <svg className="cp-top-ring" viewBox="0 0 36 36" aria-hidden>
            <circle className="cp-top-track" cx="18" cy="18" r="16" />
            <circle
              className="cp-top-fill"
              cx="18"
              cy="18"
              r="16"
              pathLength={100}
              strokeDasharray={`${percent} 100`}
            />
          </svg>
          <ArrowUp size={ICON_LG} />
        </button>
        <SidePanel
          open={toc.visible}
          container={bodyEl}
          scroller={scrollRef.current}
          deps={text}
          headings={toc.headings}
          projectId={projectId}
          rel={rel}
          transient={transient}
          source={text}
          onEdit={setActiveMark}
        />
        {activeMark && bodyEl && projectId && rel && (
          <NoteBubble
            key={activeMark.id}
            mark={activeMark}
            bodyEl={bodyEl}
            projectId={projectId}
            rel={rel}
            source={text}
            onClose={closeBubble}
          />
        )}
      </div>
    </div>
  );
}

/** 导出 PDF。正文工具条与记忆视图的工具条共用；导出期间转圈且不可再点。 */
export function ExportPdfButton({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  return (
    <button
      className={`cp-tool-btn${busy ? " busy" : ""}`}
      onClick={onClick}
      disabled={busy}
      title={busy ? tr("Exporting PDF…") : kbd(tr("Export PDF (⌘P)"))}
    >
      {busy ? <LoaderCircle size={ICON_LG} className="cp-spin" /> : <FileDown size={ICON_LG} />}
    </button>
  );
}

/**
 * 分几拍把滚动位置推到目标值。首屏时代码块还没高亮、图片还没加载，
 * scrollHeight 不够，一次 scrollTo 会被截短；后续几拍里只要用户没自己动过就继续推。
 */
function settleScroll(el: HTMLElement | null, top: number) {
  if (!el) return;
  let lastSet = -1;
  let done = false;
  for (const ms of SETTLE_DELAYS) {
    setTimeout(() => {
      if (done) return;
      if (lastSet >= 0 && Math.abs(el.scrollTop - lastSet) > 2) {
        done = true; // 用户已经在滚了，别再抢
        return;
      }
      const max = el.scrollHeight - el.clientHeight;
      el.scrollTop = Math.min(top, Math.max(0, max));
      lastSet = el.scrollTop;
      if (lastSet >= top) done = true; // 到位了，后面几拍不用再管
    }, ms);
  }
}

/** 源文件第 line 行对应的块：取 data-line ≤ line 的最后一个。 */
function nearestLine(root: HTMLElement, line: number): Element | null {
  if (line <= 0) return null;
  let best: Element | null = null;
  let bestLine = 0;
  for (const el of root.querySelectorAll<HTMLElement>("[data-line]")) {
    const n = Number(el.dataset.line);
    if (n <= line && n >= bestLine) {
      best = el;
      bestLine = n;
    }
  }
  return best;
}

/** 目标块闪一下背景。用 WAAPI 而不是加 class：React 管的 className 不该被外部改。 */
function flash(el: Element) {
  const color = getComputedStyle(document.documentElement).getPropertyValue("--c-active").trim();
  el.animate(
    [{ backgroundColor: color || "rgba(184,85,31,0.12)" }, { backgroundColor: "transparent" }],
    { duration: 1800, easing: "ease-out" },
  );
}

/** 粗略的字数：中文按字、英文按词，够用来判断「这篇有多长」。 */
function countChars(text: string): number {
  const cjk = (text.match(/[㐀-鿿豈-﫿]/g) ?? []).length;
  const words = (text.replace(/[㐀-鿿豈-﫿]/g, " ").match(/[A-Za-z0-9_]+/g) ?? [])
    .length;
  return cjk + words;
}
