/** 正文字号的可调范围。快捷键缩放（store 的 zoomFont）与设置页滑杆共用，两边不会各说各的。 */

/** 与 Rust 侧 settings_patch 的 clamp 一致 */
export const FONT_MIN = 11;
export const FONT_MAX = 24;
/** 与 Rust 侧 Settings::default 一致，⌘0 还原到这里 */
export const FONT_DEFAULT = 15;

export function clampFont(n: number): number {
  return Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round(n)));
}
