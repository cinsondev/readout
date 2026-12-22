/**
 * 字号缩放提示：⌘= / ⌘- / ⌘0 之后在正文顶部浮出一小条，过一会儿自己消失。
 *
 * 学的是浏览器的缩放气泡与阅读软件的「Aa」面板：按了快捷键要看得到「现在多大、离上下限多远」，
 * 而且条上的按钮能接着点。指针停在上面时不消失，否则正要点的时候它没了。
 * 只在快捷键缩放时出现（store 的 fontHud），设置页拖滑杆不弹 —— 那里自己就有数值。
 */

import { tr } from "../i18n";
import { useEffect, useRef, useState } from "react";

import { FONT_DEFAULT, FONT_MAX, FONT_MIN } from "../lib/fontZoom";
import { useStore } from "../store";

import "./FontHud.css";
import { kbd } from "../lib/keys";

const SHOW_MS = 1500;

export function FontHud() {
  const hud = useStore((s) => s.fontHud);
  const size = useStore((s) => s.config?.settings.fontSize ?? FONT_DEFAULT);
  const zoomFont = useStore((s) => s.zoomFont);
  const [shown, setShown] = useState(false);
  const hovering = useRef(false);
  const timer = useRef(0);

  const arm = () => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (!hovering.current) setShown(false);
    }, SHOW_MS);
  };

  useEffect(() => {
    if (!hud) return;
    setShown(true);
    arm();
    // hud 每次缩放都是新对象
  }, [hud]);

  useEffect(() => () => clearTimeout(timer.current), []);

  // 撞到上下限时短暂换成说明，否则按了没反应会以为快捷键失灵
  const label = hud?.edge ? (size >= FONT_MAX ? tr("Largest text size") : tr("Smallest text size")) : `${size} px`;
  // 刻度条：一眼看出当前处在可调范围的哪里
  const pct = ((size - FONT_MIN) / (FONT_MAX - FONT_MIN)) * 100;

  return (
    <div
      className={`font-hud${shown ? " on" : ""}`}
      aria-hidden={!shown}
      onMouseEnter={() => {
        hovering.current = true;
        clearTimeout(timer.current);
      }}
      onMouseLeave={() => {
        hovering.current = false;
        arm();
      }}
    >
      <button
        className="fh-btn fh-small"
        onClick={() => zoomFont(-1)}
        disabled={size <= FONT_MIN}
        tabIndex={shown ? 0 : -1}
        title={kbd(tr("Smaller text (⌘-)"))}
      >
        A
      </button>
      <div className="fh-mid">
        <span className={`fh-label${hud?.edge ? " edge" : ""}`}>{label}</span>
        <span className="fh-track">
          <span className="fh-fill" style={{ width: `${pct}%` }} />
        </span>
      </div>
      <button
        className="fh-btn fh-big"
        onClick={() => zoomFont(1)}
        disabled={size >= FONT_MAX}
        tabIndex={shown ? 0 : -1}
        title={kbd(tr("Larger text (⌘=)"))}
      >
        A
      </button>
      <span className="fh-sep" />
      <button
        className="fh-reset"
        onClick={() => zoomFont(0)}
        disabled={size === FONT_DEFAULT}
        tabIndex={shown ? 0 : -1}
        title={tr("Reset to the default {0} px ({1})", FONT_DEFAULT, kbd("⌘0"))}
      >
        {tr("Reset")}
      </button>
    </div>
  );
}
