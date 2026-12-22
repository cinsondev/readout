/** 明暗两套颜色只在 tokens.css 定义；写死的颜色和拼错的变量名都不报错，只会在另一套主题下看不清。 */
import { describe, expect, it } from "vitest";

import { files, many, one, read } from "./source";

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const tokens = strip(read("src/styles/tokens.css"));
const parse = (block: string) => new Map([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const light = parse(one(tokens, /:root \{([^}]*)\}/, "light theme block"));
const dark = parse(one(tokens, /:root\[data-theme="dark"\] \{([^}]*)\}/, "dark theme block"));

const styles = files("src", /\.css$/).filter((f) => f !== "src/styles/tokens.css");
const code = files("src", /\.tsx?$/).filter((f) => !/\.test\./.test(f));

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe("design tokens", () => {
  it("every color has a light and a dark value", () => {
    const colors = (m: Map<string, string>) => [...m.keys()].filter((k) => /^--(c|sc)-/.test(k)).sort();
    expect(colors(dark)).toEqual(colors(light));
  });

  it("raw colors appear only in tokens.css", () => {
    const found = styles.flatMap((f) =>
      strip(read(f))
        .split("\n")
        // mask 里的 #000 是不透明度，不是颜色
        .filter((l) => !/mask-image/.test(l) && /#[0-9a-f]{3,8}\b|\b(rgb|hsl)a?\(/i.test(l))
        .map((l) => `${f}: ${l.trim()}`),
    );
    expect(found).toEqual([]);
  });

  it("every var(--…) without a fallback is defined somewhere", () => {
    const all = [...styles, "src/styles/tokens.css", ...code].map((f) => strip(read(f)));
    const defined = new Set(all.flatMap((t) => [...t.matchAll(/(--[\w-]+)["']?\s*\]?\s*(?:as string\])?:/g)].map((m) => m[1])));
    for (const t of all) for (const m of t.matchAll(/setProperty\(\s*["'](--[\w-]+)/g)) defined.add(m[1]);
    const used = styles.flatMap((f) => many(`${strip(read(f))} var(--c-fg)`, /var\((--[\w-]+)\)/g, "variables").map((v) => `${v} in ${f}`));
    // shiki 把变量写在它生成的行内样式里
    const missing = used.filter((u) => !defined.has(u.split(" ")[0]) && !u.startsWith("--shiki-"));
    expect([...new Set(missing)]).toEqual([]);
  });

  it.each([
    ["light", light],
    ["dark", dark],
  ])("text stays readable on every background (%s)", (_, theme) => {
    // WCAG AA。--c-fg-dim 大量用在 11.5px 的小字上，没有「大字号放宽到 3:1」的豁免
    for (const fg of ["--c-fg", "--c-fg-mid", "--c-fg-dim"])
      for (const bg of ["--c-canvas", "--c-panel", "--c-rail", "--c-list"])
        expect(contrast(theme.get(fg)!, theme.get(bg)!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });
});
