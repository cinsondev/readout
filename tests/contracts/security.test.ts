/**
 * 安全边界的配置部分。挂载的可能是陌生仓库，这些设置是 sanitize 之后的最后一道防线。
 * 用例失败不等于改错了，但每一处放宽都要有人看过：确认之后连同这里一起改，并在 PR 里写明原因。
 */
import { describe, expect, it } from "vitest";

import { files, many, read, readJson, withoutComments } from "./source";

interface TauriConf {
  app: { security: { csp: Record<string, string>; dangerousDisableAssetCspModification: string[] } };
}

describe("security boundary", () => {
  const { security } = readJson<TauriConf>("src-tauri/tauri.conf.json").app;

  it("does not let a document run scripts or call out", () => {
    expect(security.csp["default-src"]).toBe("'self'");
    // 'wasm-unsafe-eval' 给 shiki 的正则引擎。'unsafe-inline' 会让文档里的事件属性跑起来，进而能调命令
    expect(security.csp["script-src"]).toBe("'self' 'wasm-unsafe-eval'");
    expect(security.csp["connect-src"]).toBe("'self' ipc: http://ipc.localhost");
    for (const d of ["object-src", "frame-src", "form-action"]) expect(security.csp[d], d).toBe("'none'");
    expect(security.dangerousDisableAssetCspModification).toEqual(["style-src"]);
  });

  it("grants the webview only the known permissions", () => {
    const caps = files("src-tauri/capabilities", /\.json$/);
    const granted = caps.flatMap((f) => readJson<{ permissions: unknown[] }>(f).permissions);
    expect(granted).toEqual(["core:default", "core:window:allow-start-dragging", "opener:default", "dialog:allow-open"]);
  });

  it("does not add a plugin that reaches files, processes or the network", () => {
    const plugins = many(read("src-tauri/Cargo.toml"), /^(tauri-plugin-[\w-]+)/gm, "Tauri plugins");
    expect(plugins.sort()).toEqual(["tauri-plugin-dialog", "tauri-plugin-opener", "tauri-plugin-single-instance"]);
  });

  it("does not open executable file types", () => {
    const launch = withoutComments(read("src-tauri/src/launch.rs")).split("#[cfg(test)]")[0];
    const listed = many(launch, /"([a-z0-9]+)"/g, "file types in launch.rs");
    const risky = "app bat cmd com command cpl desktop dll dmg exe hta jar js lnk msi pkg ps1 py rb reg scpt sh terminal tool url vbs webloc workflow wsf";
    expect(listed.filter((ext) => risky.split(" ").includes(ext))).toEqual([]);
  });
});
