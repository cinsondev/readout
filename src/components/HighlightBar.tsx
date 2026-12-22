/**
 * 选区工具条。选中正文文字后浮在选区上方，提供「高亮」「高亮+批注」「复制引用」三个入口。
 *
 * 监听 selectionchange：选区非空、完全在 bodyEl 内才出现。能不能高亮另算 ——
 * 跨顶层块的选区按块内文本重建永远找不到它，与其存一条看不见的记录，不如说明为什么不行；
 * 压在已有高亮上的不再叠一层，同一处堆几条没意义。
 *
 * 「复制引用」不受这些限制：它不落盘，只把「路径:行号 + 章节 + 原文」交给剪贴板
 * （`lib/agentPrompt.ts`）。很多时候用户只是想就这一段问 agent 一句，不想为此留一条高亮；
 * 跨段落的选区、临时查看的文档也照样能复制。
 *
 * 它是 fixed 定位，正文滚动、窗口改尺寸时要跟着重算，否则会停在原来的屏幕坐标上。
 *
 * 临时查看（externalDir）的文档不给高亮：它的根 id 退出即失效，落盘只会往配置里堆垃圾，
 * 与阅读位置、已读状态的处理一致。
 */
import { tr } from "../i18n";
import { useEffect, useState } from "react";
import { Highlighter, MessageSquarePlus, TextQuote } from "lucide-react";
import { ICON_SM } from "../ui/iconSize";

import { api, errText } from "../api";
import { copySelection } from "../lib/agentPrompt";
import {
  DEFAULT_COLOR,
  marksMemo,
  paintMarks,
  selectionAnchor,
  selectionOverlaps,
} from "../lib/marks";
import { useStore } from "../store";
import type { Mark } from "../types";

import "./HighlightBar.css";

interface Props {
  bodyEl: HTMLElement | null;
  projectId: string | null;
  rel: string | null;
  /** 临时查看的文档：不记高亮，只能复制引用 */
  transient: boolean;
  /** 文件原文，复制引用时按它把行号收窄到选中的那几行 */
  source: string | null;
  /** 「高亮+批注」建出并落盘后回调，由批注气泡接手编辑。 */
  onCreatedWithNote?: (mark: Mark) => void;
}

interface BarState {
  left: number;
  top: number;
  /** 跨段落：不能高亮，给一句说明 */
  cross: boolean;
  /** 能不能高亮（跨段落、临时查看、压在已有高亮上都不能），复制引用总是可以 */
  canMark: boolean;
  line: number;
  text: string;
  offset: number;
}

export function HighlightBar({ bodyEl, projectId, rel, transient, source, onCreatedWithNote }: Props) {
  const [st, setSt] = useState<BarState | null>(null);
  const notify = useStore((s) => s.notify);

  useEffect(() => {
    if (!bodyEl || !projectId || !rel) {
      setSt(null);
      return;
    }
    const update = () => {
      const a = selectionAnchor(bodyEl);
      if (!a) {
        setSt(null);
        return;
      }
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      const pos = { left: rect.left + rect.width / 2, top: rect.top - 40 };
      if (a === "cross") {
        setSt({ ...pos, cross: true, canMark: false, line: 0, text: "", offset: 0 });
        return;
      }
      const canMark = !transient && !selectionOverlaps(bodyEl, marksMemo.get(projectId, rel));
      setSt({ ...pos, cross: false, canMark, line: a.line, text: a.text, offset: a.offset });
    };
    document.addEventListener("selectionchange", update);
    // 正文的滚动容器不是 window，scroll 不冒泡，得在捕获阶段听
    document.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [bodyEl, projectId, rel, transient]);

  if (!st || !bodyEl || !projectId || !rel) return null;
  // 收窄后的副本给下面的 async 闭包用：TS 不会把守卫的结果带进闭包
  const pid = projectId;
  const docRel = rel;
  const body = bodyEl;

  async function addMark(withNote: boolean) {
    if (!st || !st.canMark) return;
    const mark: Mark = {
      id: crypto.randomUUID(),
      line: st.line,
      text: st.text,
      offset: st.offset,
      color: DEFAULT_COLOR,
      note: null,
      createdAt: Math.floor(Date.now() / 1000),
    };
    marksMemo.add(pid, docRel, mark);
    paintMarks(body, marksMemo.get(pid, docRel));
    // 选区的蓝底会盖住刚画的高亮，清掉它用户才看得到结果；工具条随之收起
    window.getSelection()?.removeAllRanges();
    // 落盘成功才把 mark 交给批注气泡；失败则回滚内存并提示，否则气泡里
    // 编辑的批注会指向一条已被回滚的 mark
    try {
      await api.markAdd(pid, docRel, mark);
      if (withNote) onCreatedWithNote?.(mark);
    } catch (e) {
      marksMemo.remove(pid, docRel, mark.id);
      paintMarks(body, marksMemo.get(pid, docRel));
      notify(errText(e));
    }
  }

  return (
    <div
      className="hl-bar"
      style={{ left: st.left, top: Math.max(4, st.top) }}
      // 点工具条不该清掉选区
      onMouseDown={(e) => e.preventDefault()}
    >
      {st.cross && <span className="hl-bar-hint">{tr("Highlights can’t span paragraphs")}</span>}
      {st.canMark && (
        <>
          <button className="hl-bar-btn" title={tr("Highlight")} onClick={() => void addMark(false)}>
            <Highlighter size={ICON_SM} />
            {tr("Highlight")}
          </button>
          <button className="hl-bar-btn" title={tr("Highlight and add a note")} onClick={() => void addMark(true)}>
            <MessageSquarePlus size={ICON_SM} />
            {tr("Highlight + note")}
          </button>
        </>
      )}
      {source !== null && (
        <button
          className="hl-bar-btn"
          title={tr("Copy “path:line + section + quote”. Paste it to your agent, then type your question")}
          onClick={() => copySelection(body, pid, docRel, source)}
        >
          <TextQuote size={ICON_SM} />
          {tr("Copy reference")}
        </button>
      )}
    </div>
  );
}
