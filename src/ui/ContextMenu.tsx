/**
 * 右键菜单。贴着指针出现，右 / 下放不下就翻到另一侧 —— 和系统菜单的行为一致。
 * 全应用的右键菜单都走这一个组件（标签栏、工程列表、标注面板），外观与行为只在这里定。
 *
 * 不用 Tauri 的原生菜单：原生菜单的样式跟不上明暗主题，也没法在浏览器里调试；
 * 这里只需要几条命令加一行色板，自绘的成本很低。
 *
 * 条目有三种：普通命令、分隔线（"sep"）、一行色板（`palette`，做法同访达的标签色）。
 * 危险动作不弹确认框：带 `confirm` 的命令第一次点只把自己换成确认文案，再点一次才执行，
 * 菜单一收起就等于取消 —— 确认框会把人从列表上拽走，而这里要确认的只是一句话。
 *
 * 点菜单外、按 Esc、窗口失焦或尺寸变化都会收起。外部点击在捕获阶段监听：
 * 标签的 mousedown 会被拖拽逻辑处理，冒泡阶段未必能收到。
 */
import { tr } from "../i18n";
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";

import { SPACE_COLORS, type SpaceColor } from "../types";

import "./ContextMenu.css";

export interface MenuItem {
  label: string;
  /** 右侧的快捷键提示 */
  hint?: string;
  disabled?: boolean;
  /** 危险动作（移除、删除），红字 */
  danger?: boolean;
  /** 要再点一次才执行：第一次点击后这一项换成这句话，菜单不收起 */
  confirm?: string;
  onSelect: () => void;
}

/** 一行色板：「不设颜色」加上 8 个强调色 */
interface MenuPalette {
  /** 当前色名，空串 = 没设 */
  palette: SpaceColor | "";
  onPick: (color: SpaceColor | "") => void;
}

/** 一行任意色名的色点（高亮色这种不是空间色的集合用它），没有「不设颜色」 */
interface MenuSwatches {
  swatches: readonly string[];
  current: string;
  /** 色名 → 色值 CSS 变量名；不传按 `--sc-<色名>` */
  cssVar?: (c: string) => string;
  names?: Record<string, string>;
  onPick: (c: string) => void;
}

/** "sep" 是一条分隔线 */
export type MenuEntry = MenuItem | MenuPalette | MenuSwatches | "sep";

interface Props {
  x: number;
  y: number;
  items: MenuEntry[];
  onClose: () => void;
}

/** 离窗口边缘至少留这么多，菜单不贴边 */
const EDGE = 4;

const COLOR_NAMES: Record<SpaceColor, string> = {
  red: tr("Red"),
  orange: tr("Orange"),
  yellow: tr("Yellow"),
  green: tr("Green"),
  blue: tr("Blue"),
  purple: tr("Purple"),
  pink: tr("Pink"),
  gray: tr("Gray"),
};

export function ContextMenu({ x, y, items, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  /** 正等着第二次点击的那一项 */
  const [armed, setArmed] = useState<number | null>(null);

  // 先按指针位置画出来量尺寸，再决定要不要翻面；在绘制前完成，不会闪一下。
  // 确认文案比原来的长，换上之后菜单变宽，得重新量一次
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setPos({
      left: x + r.width > window.innerWidth - EDGE ? Math.max(EDGE, x - r.width) : x,
      top: y + r.height > window.innerHeight - EDGE ? Math.max(EDGE, y - r.height) : y,
    });
  }, [x, y, armed]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // 别让 Esc 继续传给弹框或查找条
      e.stopPropagation();
      onClose();
    };
    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      className="ctx-menu"
      role="menu"
      style={pos}
      // 菜单上再右键不该弹出 webview 自带的菜单
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((it, i) => {
        if (it === "sep") return <div key={i} className="ctx-sep" role="separator" />;
        if ("palette" in it) {
          const pick = (c: SpaceColor | "") => {
            onClose();
            if (c !== it.palette) it.onPick(c);
          };
          return (
            <div key={i} className="ctx-palette" role="group" aria-label={tr("Color")}>
              <button
                className={`ctx-swatch none${it.palette === "" ? " active" : ""}`}
                title={tr("No color")}
                onClick={() => pick("")}
              />
              {SPACE_COLORS.map((c) => (
                <button
                  key={c}
                  className={`ctx-swatch${it.palette === c ? " active" : ""}`}
                  style={{ "--sw": `var(--sc-${c})` } as CSSProperties}
                  title={COLOR_NAMES[c]}
                  onClick={() => pick(c)}
                />
              ))}
            </div>
          );
        }
        if ("swatches" in it) {
          return (
            <div key={i} className="ctx-palette" role="group" aria-label={tr("Color")}>
              {it.swatches.map((c) => (
                <button
                  key={c}
                  className={`ctx-swatch${it.current === c ? " active" : ""}`}
                  style={{ "--sw": `var(${it.cssVar ? it.cssVar(c) : `--sc-${c}`})` } as CSSProperties}
                  title={it.names?.[c] ?? c}
                  onClick={() => {
                    onClose();
                    if (c !== it.current) it.onPick(c);
                  }}
                />
              ))}
            </div>
          );
        }
        const asking = armed === i;
        return (
          <button
            key={i}
            className={`ctx-item${it.danger ? " danger" : ""}${asking ? " armed" : ""}`}
            role="menuitem"
            disabled={it.disabled}
            onClick={() => {
              if (it.confirm && !asking) {
                setArmed(i);
                return;
              }
              onClose();
              it.onSelect();
            }}
          >
            <span className="ctx-label">{asking ? it.confirm : it.label}</span>
            {it.hint && <kbd className="ctx-hint">{it.hint}</kbd>}
          </button>
        );
      })}
    </div>
  );
}
