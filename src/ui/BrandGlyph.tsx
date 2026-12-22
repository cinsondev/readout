/**
 * 产品符号：抽屉 logo 的骨架，三根条。文档全开、记忆半开、代码关着，对应人读它们的先后。
 *
 * 界面里不用 `src-tauri/icons/icon.svg` 那张 App 图标：它是给 Dock 画的，带底板、多色和纸张细节，
 * 缩到十几像素就糊成一块贴纸。这里只留结构，颜色走 token（陶土橙 / 记忆蓝紫 / 灰），明暗主题自动跟随。
 */
export function BrandGlyph({ size = 12 }: { size?: number }) {
  return (
    <svg className="brand-glyph" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <rect x="0.5" y="2" width="12" height="3.3" rx="1.1" style={{ fill: "var(--c-accent)" }} />
      <rect x="2" y="6.35" width="12" height="3.3" rx="1.1" style={{ fill: "var(--c-mem)" }} />
      <rect x="3.5" y="10.7" width="12" height="3.3" rx="1.1" style={{ fill: "var(--c-fg-dim)" }} />
    </svg>
  );
}
