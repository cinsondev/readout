/**
 * 代码块：shiki 同步高亮 + 悬停复制 / 换行切换 + 长块折叠。
 *
 * 折叠与换行都是这一块自己的视图状态，不进 store、不落盘：换个文档再回来恢复默认，
 * 读者对某块代码的取舍不值得跨会话记住。
 */
import { tr } from "../i18n";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronUp, Copy, WrapText } from "lucide-react";
import { ICON_SM } from "../ui/iconSize";

import { api, errText } from "../api";
import { useStore } from "../store";
import { FOLD_MIN_LINES, FOLD_PREVIEW_LINES, UNFOLD_EVENT } from "../lib/fold";
import { ensureLang, SHIKI_THEMES, useHighlighter } from "./highlighter";

import "./CodeBlock.css";

export function CodeBlock({ lang, code }: { lang?: string; code: string }) {
  const hl = useHighlighter();
  const [copied, setCopied] = useState(false);
  /** 按需加载语言完成后自增，用来触发这一块重新高亮 */
  const [langTick, setLangTick] = useState(0);

  const lineCount = useMemo(() => code.split("\n").length, [code]);
  const foldable = lineCount > FOLD_MIN_LINES;
  const [folded, setFolded] = useState(true);
  const isFolded = foldable && folded;
  const [wrap, setWrap] = useState(false);
  /** 横向是否真的溢出：不溢出时换行按钮没有意义，不出现 */
  const [overflow, setOverflow] = useState(false);
  /** 折叠高度按第 N+1 行的实际位置量，开了换行也正好露出 N 行源码；量不到时走 CSS 兜底 */
  const [foldH, setFoldH] = useState<number | null>(null);

  const notify = useStore((s) => s.notify);
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const html = useMemo(() => {
    if (!hl) return null;
    try {
      return hl.codeToHtml(code, {
        lang: ensureLang(hl, lang, () => setLangTick((n) => n + 1)),
        themes: SHIKI_THEMES,
        // false = 只输出 --shiki-light / --shiki-dark 变量，由 CSS 决定用哪套
        defaultColor: false,
      });
    } catch (e) {
      console.error("[readout] failed to highlight code", e);
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- langTick 表示语言已按需加载完，hl 引用没变但结果会变
  }, [hl, lang, code, langTick]);
  // React 19 按对象引用比较 dangerouslySetInnerHTML，每次渲染给新对象就会重写 innerHTML：
  // 复制、折叠、换行一触发重渲染，查找 / 标注手里的 Range 就全落在被换掉的旧节点上
  const inner = useMemo(() => (html ? { __html: html } : null), [html]);

  const measure = useCallback(() => {
    const body = bodyRef.current;
    if (!body) return;
    setOverflow(body.scrollWidth > body.clientWidth + 1);
    if (!foldable) return;
    const next = body.querySelectorAll(".line")[FOLD_PREVIEW_LINES];
    if (!next) return setFoldH(null);
    // 行框顶端比行内 span 的顶端高出半个行距，减 2px 免得露出下一行的字头
    const h = Math.round(next.getBoundingClientRect().top - body.getBoundingClientRect().top) - 2;
    setFoldH(h > 0 ? h : null);
  }, [foldable]);

  // 宽度变化（拖栏宽、换行开关）会改变溢出与折行，内容变化（高亮就位）会改变行位置
  useLayoutEffect(() => {
    measure();
    const body = bodyRef.current;
    if (!body) return;
    const ro = new ResizeObserver(measure);
    ro.observe(body);
    return () => ro.disconnect();
  }, [measure, html, wrap]);

  // 查找 / 定位命中折叠区时由 revealFolded 通知展开；它已同步改过 DOM，这里只对齐状态
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onUnfold = () => setFolded(false);
    el.addEventListener(UNFOLD_EVENT, onUnfold);
    return () => el.removeEventListener(UNFOLD_EVENT, onUnfold);
  }, []);

  function collapse() {
    const el = rootRef.current;
    setFolded(true);
    if (!el) return;
    // 收起后块的底部会一下子往上缩几百像素，读者若已滚过块顶，就会被甩到后面很远的正文里。
    // 等这一帧布局完成后，把块顶拉回视野上方附近
    requestAnimationFrame(() => {
      const sc = scrollParent(el);
      if (!sc) return;
      const top = el.getBoundingClientRect().top - sc.getBoundingClientRect().top;
      if (top < 0) sc.scrollTo({ top: Math.max(0, sc.scrollTop + top - 72) });
    });
  }

  const hidden = lineCount - FOLD_PREVIEW_LINES;
  // 折叠高度挂成根节点上的变量、由 [data-folded] 规则取用：revealFolded 只摘掉属性就能同步解除限高，
  // 若写成 cb-body 的内联 max-height，React 重渲染前那一刻块仍是矮的，调用方量到的位置就错了
  const rootStyle = foldH ? ({ "--cb-fold-h": `${foldH}px` } as React.CSSProperties) : undefined;

  return (
    <div
      ref={rootRef}
      className="cb"
      style={rootStyle}
      data-folded={isFolded ? "" : undefined}
      data-wrap={wrap ? "" : undefined}
    >
      <div className="cb-bar">
        <span className="cb-lang">{lang ?? ""}</span>
        <span className="cb-acts">
          {(overflow || wrap) && (
            <button
              className={`cb-act${wrap ? " on" : ""}`}
              title={wrap ? tr("Turn off line wrap") : tr("Wrap lines")}
              aria-pressed={wrap}
              onClick={() => setWrap((v) => !v)}
            >
              <WrapText size={ICON_SM} />
            </button>
          )}
          <button
            className="cb-copy"
            title={tr("Copy")}
            onClick={() => {
              // 与别处一样走 Rust 侧剪贴板：webview 的 navigator.clipboard 失焦时会拒绝，且失败没有提示
              api
                .clipboardWrite(code)
                .then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1400);
                })
                .catch((err) => notify(errText(err)));
            }}
          >
            {copied ? <Check size={ICON_SM} /> : <Copy size={ICON_SM} />}
          </button>
        </span>
      </div>
      {inner ? (
        <div ref={bodyRef} className="cb-body" dangerouslySetInnerHTML={inner} />
      ) : (
        // 高亮器还没就绪：先给纯文本，版式与高亮后一致，不会跳动
        <div ref={bodyRef} className="cb-body">
          <pre className="shiki">
            <code>{code}</code>
          </pre>
        </div>
      )}
      {foldable &&
        (isFolded ? (
          <button className="cb-fold" onClick={() => setFolded(false)}>
            <ChevronDown size={ICON_SM} />
            {tr("Show {0} more {0|line|lines}", hidden)}
          </button>
        ) : (
          <button className="cb-fold" onClick={collapse}>
            <ChevronUp size={ICON_SM} />
            {tr("Collapse")}
          </button>
        ))}
    </div>
  );
}

/** 最近的纵向滚动祖先。正文的滚动容器归 ContentPane 管，这里按 DOM 找，不去依赖它。 */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === "auto" || oy === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return (document.scrollingElement as HTMLElement | null) ?? null;
}
