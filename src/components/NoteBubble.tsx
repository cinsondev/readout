/**
 * 批注气泡。点已有高亮时弹出，可编辑批注、换颜色、删除高亮。
 *
 * 贴在高亮第一行的上方，放不下翻到下方；正文滚动、窗口改尺寸时重算位置（fixed 定位不跟
 * 就会停在原来的屏幕坐标上）。Esc 放弃这次编辑（颜色也还原），回车或失焦保存，
 * ⇧回车换行 —— 批注多半是一句话，回车就该是「好了」。
 *
 * ⌘回车（或复制按钮）= 保存并复制给 agent：读到一处、写完一句就想发出去的时候，
 * 不该再绕去标注面板右键。复制用的是框里正在写的批注，不等落盘回来。
 *
 * 写盘失败就回滚内存并提示，与工具条新增高亮的处理一致 —— 气泡里看着改成功了、
 * 重启后却没有，比当场报错更糟。
 */
import { tr } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { Copy, Trash2 } from "lucide-react";
import { ICON_SM } from "../ui/iconSize";

import { MARK_COLOR_NAMES, MARK_COLORS, marksMemo, paintMarks, rectsOf } from "../lib/marks";
import { copyMark } from "../lib/agentPrompt";
import { removeMark, updateMark } from "../lib/marksOps";
import type { Mark } from "../types";

import "./NoteBubble.css";
import { kbd } from "../lib/keys";

interface Props {
  mark: Mark;
  bodyEl: HTMLElement;
  projectId: string;
  rel: string;
  /** 文件原文，复制给 agent 时算行号用 */
  source: string | null;
  onClose: () => void;
}

export function NoteBubble({ mark, bodyEl, projectId, rel, source, onClose }: Props) {
  const [text, setText] = useState(mark.note ?? "");
  const [color, setColor] = useState(mark.color);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  // save/remove/cancel 任一执行后置真，防止卸载时 onBlur 再跑一次 save 覆盖原批注
  const done = useRef(false);

  // 点气泡外面就保存收起。不能只靠 textarea 的 onBlur：焦点若没落在它身上
  // （比如刚打开时用户先点了别处），blur 永远不会来
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) save();
    };
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
  });

  useEffect(() => {
    const place = () => {
      const box = ref.current?.getBoundingClientRect();
      if (!box) return;
      const r = rectsOf(bodyEl, mark)[0];
      if (!r) {
        // 正文被外部改了，这条高亮已经找不到原文：气泡没有落脚点，收起
        done.current = true;
        onClose();
        return;
      }
      const left = Math.min(
        Math.max(8, r.left + r.width / 2 - box.width / 2),
        window.innerWidth - box.width - 8,
      );
      const above = r.top - box.height - 6;
      setPos({ left, top: above < 0 ? r.bottom + 6 : above });
      // 定位前气泡是透明的，autoFocus 在那一刻可能没落下；就位后再聚焦一次
      ref.current?.querySelector("textarea")?.focus();
    };
    const raf = requestAnimationFrame(place);
    document.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [bodyEl, mark, onClose]);

  function repaint() {
    paintMarks(bodyEl, marksMemo.get(projectId, rel));
  }

  function save() {
    if (done.current) return;
    done.current = true;
    const t = text.trim();
    void updateMark(bodyEl, projectId, rel, mark, color, t || null);
    onClose();
  }

  /** 保存并复制给 agent。先算位置再保存：保存会收起气泡，但不会动正文 DOM */
  function saveAndCopy() {
    if (done.current || source === null) return;
    copyMark(bodyEl, projectId, rel, source, mark, text.trim() || null);
    save();
  }

  function cancel() {
    if (done.current) return;
    done.current = true;
    if (color !== mark.color) {
      marksMemo.update(projectId, rel, mark.id, mark.color, mark.note ?? null);
      repaint();
    }
    onClose();
  }

  /** 换色即时画出来看效果，落盘等保存；Esc 会还原 */
  function pickColor(c: string) {
    setColor(c);
    marksMemo.update(projectId, rel, mark.id, c, mark.note ?? null);
    repaint();
  }

  function remove() {
    if (done.current) return;
    done.current = true;
    onClose();
    void removeMark(bodyEl, projectId, rel, mark);
  }

  return (
    <div
      className="nb-wrap"
      ref={ref}
      // 未定位时放到屏幕外并透明。不能用 visibility: hidden —— 不可见元素不可聚焦，
      // textarea 的 autoFocus 会落空，之后点外面也等不到 blur
      style={pos ?? { left: -9999, top: -9999, opacity: 0 }}
    >
      <div className="nb-box">
        <textarea
          className="nb-text"
          value={text}
          autoFocus
          placeholder={kbd(tr("Add a note… (⇧Enter for a new line)"))}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") cancel();
            else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              saveAndCopy();
            } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              // 输入法候选词确认时的回车不算（isComposing），否则中文还没打完就保存了
              e.preventDefault();
              save();
            }
          }}
          onBlur={save}
        />
        {/* 只在动作行上拦 mousedown：点色板、复制和删除不让 textarea 失焦（否则先触发 save），
            而 textarea 本身要能用鼠标定位光标、拖拽改高度 */}
        <div className="nb-actions" onMouseDown={(e) => e.preventDefault()}>
          <div className="nb-colors">
            {MARK_COLORS.map((c) => (
              <button
                key={c}
                className={`nb-swatch ${c}${c === color ? " on" : ""}`}
                title={MARK_COLOR_NAMES[c] ?? c}
                onClick={() => pickColor(c)}
              />
            ))}
          </div>
          <span className="nb-btns">
            {source !== null && (
              <button className="nb-btn" title={kbd(tr("Save and copy for agent (⌘Enter)"))} onClick={saveAndCopy}>
                <Copy size={ICON_SM} />
              </button>
            )}
            <button className="nb-btn danger" title={tr("Delete highlight")} onClick={() => void remove()}>
              <Trash2 size={ICON_SM} />
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}
