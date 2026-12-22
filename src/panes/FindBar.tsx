/**
 * 正文页内查找条（⌘F）。
 *
 * webview 没有浏览器那条原生查找栏，而「⌘K 搜到了、进了文档却找不到那一行」
 * 是全文搜索的最后一公里。搜索结果打开文档时会把关键词作为 seed 带进来，
 * 查找条自动打开并高亮全部命中，当前项落在命中行附近。
 *
 * 交互：输入即查、Enter 下一处、Shift+Enter 上一处、Esc 关闭。
 */
import { tr } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { CaseSensitive, ChevronDown, ChevronUp, Regex, WholeWord, X } from "lucide-react";
import { ICON_MD } from "../ui/iconSize";

import { clear, findRanges, firstAtOrAfter, paint, scrollTo } from "../lib/find";
import { useStore } from "../store";

import "./FindBar.css";

interface Props {
  /** 正文根节点，匹配只在它里面找。 */
  container: HTMLElement | null;
  /** 滚动容器。 */
  scroller: HTMLElement | null;
  /** 正文变了（换文档 / 外部改动）要重新匹配。 */
  deps: unknown;
  /** 首次匹配时把当前项定位到这个元素之后（搜索结果的命中行）。 */
  anchor: Element | null;
}

export function FindBar({ container, scroller, deps, anchor }: Props) {
  const open = useStore((s) => s.findOpen);
  const seed = useStore((s) => s.findSeed);
  const setFindOpen = useStore((s) => s.setFindOpen);

  const [query, setQuery] = useState("");
  const [ranges, setRanges] = useState<Range[]>([]);
  const [cur, setCur] = useState(0);
  // 匹配模式。仅本组件持有，关闭即重置 —— 与编辑器查找条一致
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regex, setRegex] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const seenSeed = useRef(0);
  /** anchor 只在「这一次 seed」的首轮匹配时生效，之后用户翻页不该再被拉回去 */
  const anchorPending = useRef(false);

  // 打开：聚焦；带了新的 seed 就预填
  useEffect(() => {
    if (!open) return;
    if (seed.token !== seenSeed.current) {
      seenSeed.current = seed.token;
      if (seed.query !== null) {
        setQuery(seed.query);
        anchorPending.current = true;
      }
    }
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, [open, seed]);

  // Esc 不能只绑在输入框上：从 ⌘K 跳进来时查找条是读完正文后才打开的，
  // 焦点未必落在框里，点过正文后更是如此。别的输入框、弹框开着时 Esc 归它们
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if ((e.target as Element | null)?.closest?.("input, textarea, [contenteditable]")) return;
      if (document.querySelector(".modal-overlay, .cmdk-overlay")) return;
      setFindOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setFindOpen]);

  // 关闭：清掉高亮
  useEffect(() => {
    if (!open) clear();
  }, [open]);

  // 匹配。正文 DOM 就位后才能做，所以依赖 container；deps 变化表示正文重渲染了
  useEffect(() => {
    if (!open || !container) return;
    const q = query.trim();
    if (!q) {
      // seed 是异步落进 query 的，空词这一轮不能把 anchor 的「待用」状态消耗掉
      setRanges([]);
      clear();
      return;
    }
    const rs = findRanges(container, q, { caseSensitive, wholeWord, regex });
    setRanges(rs);
    const start = anchorPending.current ? firstAtOrAfter(rs, anchor) : 0;
    anchorPending.current = false;
    setCur(start);
    paint(rs, start);
    if (rs[start] && scroller) scrollTo(scroller, rs[start]);
    // deps 只是触发信号，不在函数体里使用
  }, [open, container, query, deps, anchor, scroller, caseSensitive, wholeWord, regex]);

  function step(dir: 1 | -1) {
    if (ranges.length === 0) return;
    const next = (cur + dir + ranges.length) % ranges.length;
    setCur(next);
    paint(ranges, next);
    if (scroller) scrollTo(scroller, ranges[next]);
  }

  if (!open) return null;

  return (
    <div className="findbar">
      <input
        ref={inputRef}
        value={query}
        placeholder={regex ? tr("Regular expression…") : tr("Find in this page…")}
        spellCheck={false}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            // Modal 也在 window 上听 Esc，这里只该关查找条
            e.stopPropagation();
            setFindOpen(false);
          } else if (e.key === "Enter") {
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
          }
        }}
      />
      <button
        className={`findbar-toggle${caseSensitive ? " on" : ""}`}
        title={tr("Match case")}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setCaseSensitive((v) => !v)}
      >
        <CaseSensitive size={ICON_MD} />
      </button>
      <button
        className={`findbar-toggle${wholeWord ? " on" : ""}`}
        title={tr("Match whole word")}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setWholeWord((v) => !v)}
      >
        <WholeWord size={ICON_MD} />
      </button>
      <button
        className={`findbar-toggle${regex ? " on" : ""}`}
        title={tr("Regular expression")}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setRegex((v) => !v)}
      >
        <Regex size={ICON_MD} />
      </button>
      <span className={`findbar-count${query && ranges.length === 0 ? " none" : ""}`}>
        {query ? (ranges.length ? `${cur + 1} / ${ranges.length}` : tr("No results")) : ""}
      </span>
      <button title={tr("Previous (Shift+Enter)")} onClick={() => step(-1)} disabled={!ranges.length}>
        <ChevronUp size={ICON_MD} />
      </button>
      <button title={tr("Next (Enter)")} onClick={() => step(1)} disabled={!ranges.length}>
        <ChevronDown size={ICON_MD} />
      </button>
      <button title={tr("Close (Esc)")} onClick={() => setFindOpen(false)}>
        <X size={ICON_MD} />
      </button>
    </div>
  );
}
