/** 前后端、样式与配置里各写一份的常量。 */
import { describe, expect, it } from "vitest";

import { files, many, one, read, readJson, strings, withoutComments } from "./source";

const rust = (file: string) => withoutComments(read(`src-tauri/src/${file}.rs`));
const ts = (file: string) => withoutComments(read(`src/${file}`));

describe("shared constants", () => {
  it("default excluded folders match, so “Restore defaults” restores the real defaults", () => {
    const back = strings(one(rust("config"), /DEFAULT_EXCLUDE_DIRS: &\[&str\] = &\[([^\]]*)\]/, "DEFAULT_EXCLUDE_DIRS in config.rs"));
    const front = strings(one(ts("types.ts"), /DEFAULT_EXCLUDE_DIRS = \[([^\]]*)\]/, "DEFAULT_EXCLUDE_DIRS in types.ts"));
    expect(front).toEqual(back);
  });

  it("highlight colors match and each one has a style", () => {
    const back = strings(one(rust("marks"), /COLORS: &\[&str\] = &\[([^\]]*)\]/, "COLORS in marks.rs"));
    const front = strings(one(ts("lib/marks.ts"), /MARK_COLORS = \[([^\]]*)\]/, "MARK_COLORS in marks.ts"));
    // Rust 不认的颜色保存时会被拒绝；没有样式的颜色保存成功却看不见
    expect(front).toEqual(back);
    const screen = many(read("src/panes/ContentPane.css"), /::highlight\(readout-marks-(\w+)\)/g, "highlight styles");
    const print = many(read("src/print/print.css"), /\.pv-mark-(\w+)/g, "print highlight styles");
    // note 是带批注的下划线样式，不是颜色
    expect([...new Set(screen)].filter((c) => c !== "note").sort()).toEqual([...back].sort());
    expect([...new Set(print)].sort()).toEqual([...back].sort());
  });

  it("the text size range and default match", () => {
    const front = ts("lib/fontZoom.ts");
    const num = (name: string) => one(front, new RegExp(`${name} = (\\d+)`), name);
    expect(one(rust("commands"), /font_size = v\.clamp\(([^)]*)\)/, "font size clamp")).toBe(`${num("FONT_MIN")}, ${num("FONT_MAX")}`);
    expect(one(rust("config"), /font_size: (\d+)/, "default font size")).toBe(num("FONT_DEFAULT"));
  });

  it("the language list matches", () => {
    const back = strings(one(rust("i18n"), /CHOICES: [^=]*= &?\[([^\]]*)\]/, "CHOICES in i18n.rs"));
    const front = strings(one(ts("types.ts"), /type LanguageChoice = ([^;]*);/, "LanguageChoice"));
    expect(front.sort()).toEqual(back.sort());
  });

  it("every event the frontend listens to is emitted by Rust, and the reverse", () => {
    const back = files("src-tauri/src", /\.rs$/).flatMap((f) => [...withoutComments(read(f)).matchAll(/\.emit\("([\w-]+)"/g)].map((m) => m[1]));
    const front = files("src", /\.tsx?$/).flatMap((f) => [...withoutComments(read(f)).matchAll(/\blisten(?:<[^>]*>)?\("([\w-]+)"/g)].map((m) => m[1]));
    expect(new Set(back).size).toBeGreaterThan(0);
    expect([...new Set(front)].sort()).toEqual([...new Set(back)].sort());
  });

  it("the image protocol has one name in Rust, the frontend and the CSP", () => {
    const name = one(rust("lib"), /register_uri_scheme_protocol\("([\w-]+)"/, "registered protocol");
    expect(one(ts("lib/path.ts"), /convertFileSrc\([^,]*, "([\w-]+)"\)/, "protocol in path.ts")).toBe(name);
    const conf = readJson<{ app: { security: { csp: Record<string, string> } } }>("src-tauri/tauri.conf.json");
    expect(conf.app.security.csp["img-src"].split(" ")).toContain(`${name}:`);
  });

  it("the PDF export window uses the same globals on both sides", () => {
    const back = rust("export/mod");
    for (const name of ["__READOUT_PRINT__", "__readoutPrintTick"]) {
      expect(back, `${name} in export/mod.rs`).toContain(name);
      expect(ts("main.tsx") + ts("print/PrintView.tsx"), `${name} in the frontend`).toContain(name);
    }
  });
});

describe("version", () => {
  it("is the same everywhere", () => {
    const expected = readJson<{ version: string }>("package.json").version;
    const section = (text: string) => one(text, /\[package\][^[]*?\nversion = "([^"]+)"/, "version in Cargo.toml");
    // 更新检查、安装包文件名、关于窗口各读各的，不一致时用户报的版本号对不上代码
    expect(readJson<{ version: string }>("src-tauri/tauri.conf.json").version).toBe(expected);
    expect(section(read("src-tauri/Cargo.toml"))).toBe(expected);
    expect(one(read("src-tauri/Cargo.lock"), /name = "readout"\nversion = "([^"]+)"/, "readout in Cargo.lock")).toBe(expected);
  });

  // 主、次版本不同时 `tauri build` 直接拒绝打包，而 CI 不打包，要到发版那一刻才知道
  it.each([
    ["tauri", "api"],
    ["tauri-plugin-dialog", "plugin-dialog"],
    ["tauri-plugin-opener", "plugin-opener"],
  ])("%s and @tauri-apps/%s are on the same minor version", (crate, pkg) => {
    const minor = (v: string) => v.split(".").slice(0, 2).join(".");
    const back = one(read("src-tauri/Cargo.lock"), new RegExp(`name = "${crate}"\\nversion = "([^"]+)"`), `${crate} in Cargo.lock`);
    const front = one(read("pnpm-lock.yaml"), new RegExp(`'@tauri-apps/${pkg}':\\n\\s+specifier: .*\\n\\s+version: ([\\d.]+)`), `${pkg} in pnpm-lock.yaml`);
    expect(minor(front), `Upgrade @tauri-apps/${pkg} and the ${crate} crate together, or the release build stops`).toBe(minor(back));
  });

  // PDF 导出把 Tauri 给的 WebView2 对象交给这两个库。出现第二个版本就是两套互不相认的类型，只在 Windows 上编译失败
  it.each(["windows", "webview2-com"])("there is one version of %s, the one Tauri uses", (crate) => {
    const found = many(read("src-tauri/Cargo.lock"), new RegExp(`name = "${crate}"\\nversion = "([^"]+)"`, "g"), `${crate} in Cargo.lock`);
    expect(found, `Set ${crate} in Cargo.toml to the version Tauri depends on`).toHaveLength(1);
  });
});
