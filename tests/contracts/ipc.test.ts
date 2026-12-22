/**
 * 前后端契约：命令、参数、模型字段。
 * 两边各写各的，漏一处不会编译失败，要到用户点了那个按钮才炸。
 */
import { describe, expect, it } from "vitest";

import { balanced, camel, many, one, read, topLevel, withoutComments } from "./source";

const commandsRs = withoutComments(read("src-tauri/src/commands.rs"));
const apiTs = withoutComments(read("src/api/index.ts"));
const typesTs = withoutComments(read("src/types.ts"));

interface Command {
  async: boolean;
  args: string[];
}

/** Rust 侧的命令。State / AppHandle / Request 由 Tauri 注入，不是前端要传的参数。 */
const commands = new Map<string, Command>();
for (const m of commandsRs.matchAll(/#\[tauri::command(\(async\))?\]\s*pub (async )?fn (\w+)(\()/g)) {
  const params = balanced(commandsRs, m.index + m[0].length - 1);
  commands.set(m[3], {
    async: !!(m[1] || m[2]),
    args: topLevel(params)
      .map((p) => /^(\w+)\s*:\s*(.+)$/s.exec(p))
      .filter((p) => p !== null && !/^(State<|AppHandle|WebviewWindow|Window|tauri::)/.test(p[2]))
      .map((p) => camel(p![1]))
      .sort(),
  });
}

/** 前端的调用：命令名 → 传过去的键。 */
const calls = new Map<string, string[]>();
for (const m of apiTs.matchAll(/\binvoke(<)?/g)) {
  let at = m.index + "invoke".length;
  if (m[1]) {
    let depth = 0;
    do {
      if (apiTs[at] === "<") depth++;
      if (apiTs[at] === ">") depth--;
      at++;
    } while (depth > 0);
  }
  if (apiTs[at] !== "(") continue; // import { invoke }
  const [name, payload] = topLevel(balanced(apiTs, at));
  const keys = payload?.startsWith("{") ? topLevel(payload.slice(1, -1)).map((k) => k.split(":")[0].trim()) : [];
  calls.set(name.slice(1, -1), keys.sort());
}

describe("commands", () => {
  const names = [...commands.keys()].sort();

  it("are all registered in generate_handler!", () => {
    const lib = withoutComments(read("src-tauri/src/lib.rs"));
    const registered = many(lib, /commands::(\w+)/g, "registered commands");
    // 漏注册：前端调用时报「command not found」
    expect(registered.sort()).toEqual(names);
  });

  it("all have a wrapper in src/api/index.ts", () => {
    expect([...calls.keys()].sort()).toEqual(names);
  });

  it.each(names)("%s receives the arguments it declares", (name) => {
    // Tauri 按 camelCase 的键取参数。Option 参数漏传不会报错，只会悄悄变成 None
    expect(calls.get(name)).toEqual(commands.get(name)?.args);
  });

  it("run off the main thread unless they only read memory", () => {
    const sync = names.filter((n) => !commands.get(n)?.async);
    // 不带 (async) 的命令在主线程执行，碰文件系统会让整个窗口卡住。
    // 往这里加名字之前，先确认它不读写文件、不等锁
    expect(sync).toEqual(["config_get", "memory_claude_home", "platform", "print_ready", "ui_language"]);
  });

  it("never take an absolute path, except when mounting a folder the user picked", () => {
    const takesPath = names.filter((n) => commands.get(n)?.args.some((a) => /path|dir|file/i.test(a)));
    expect(takesPath).toEqual(["cluster_discover", "project_add_many", "project_set_path"]);
  });
});

/** TS 接口 → Rust 结构体。新增跨边界的模型要在这里登记，漏登记由下面的用例发现。 */
const MODELS: Record<string, [file: string, struct: string]> = {
  Space: ["config", "Space"],
  Project: ["config", "Project"],
  ProjectOrder: ["project", "OrderItem"],
  Settings: ["config", "Settings"],
  MemorySettings: ["config", "MemorySettings"],
  ClaudeHome: ["memory", "ClaudeHome"],
  OpenTab: ["config", "OpenTab"],
  Mark: ["config", "Mark"],
  MarkHit: ["marks", "MarkHit"],
  ReadState: ["config", "ReadState"],
  UiState: ["config", "UiState"],
  PrintSpec: ["export/mod", "PrintSpec"],
  Config: ["config", "Config"],
  ProjectHealth: ["commands", "ProjectHealth"],
  SettingsPatch: ["commands", "SettingsPatch"],
  SpacePatch: ["commands", "SpacePatch"],
  UiPatch: ["commands", "UiPatch"],
  DocMeta: ["scan", "DocMeta"],
  DirNode: ["scan", "DirNode"],
  ScanResult: ["scan", "ScanResult"],
  DocContent: ["commands", "DocContent"],
  SearchFields: ["search", "Fields"],
  SearchHit: ["search", "SearchHit"],
  Cluster: ["discover", "Cluster"],
  Discovery: ["discover", "Discovery"],
  Elsewhere: ["project", "Elsewhere"],
  Absorbed: ["project", "Absorbed"],
  PendingAbsorb: ["project", "PendingAbsorb"],
  AddManyResult: ["project", "AddManyResult"],
  LinkTarget: ["links", "LinkTarget"],
  MemoryItem: ["memory", "MemoryItem"],
  MemorySource: ["memory", "Source"],
  Instruction: ["memory", "Instruction"],
  MemoryScan: ["memory", "MemoryScan"],
  MemoryHit: ["memory", "MemoryHit"],
  MemoryDoc: ["commands", "MemoryDoc"],
};

function rustFields(file: string, struct: string): string[] {
  const src = withoutComments(read(`src-tauri/src/${file}.rs`));
  const m = new RegExp(`((?:#\\[[^\\n]*\\]\\s*)*)pub struct ${struct} (\\{)`).exec(src);
  if (!m) throw new Error(`struct ${struct} not found in ${file}.rs. If it moved, update MODELS in this test.`);
  if (!m[1].includes('rename_all = "camelCase"')) {
    throw new Error(`struct ${struct} crosses the IPC boundary and needs #[serde(rename_all = "camelCase")].`);
  }
  const body = balanced(src, m.index + m[0].length - 1);
  return [...body.matchAll(/((?:#\[[^\n]*\]\s*)*)pub (\w+):/g)]
    .filter(([, attrs]) => !/\bskip(_serializing)?\b(?!_if)/.test(attrs))
    .map(([, , name]) => camel(name))
    .sort();
}

function tsFields(name: string): string[] {
  const m = new RegExp(`export interface ${name} (\\{)`).exec(typesTs);
  if (!m) throw new Error(`interface ${name} not found in src/types.ts. If it was removed, update MODELS in this test.`);
  return many(balanced(typesTs, m.index + m[0].length - 1), /^\s*(\w+)\??:/gm, `fields in ${name}`).sort();
}

describe("models", () => {
  it.each(Object.entries(MODELS))("%s has the same fields in Rust and TypeScript", (ts, [file, struct]) => {
    // 少一个字段：前端读到 undefined，或 patch 里的改动被 serde 悄悄丢掉
    expect(tsFields(ts)).toEqual(rustFields(file, struct));
  });

  it("are all listed in this test", () => {
    const declared = many(typesTs, /export interface (\w+)/g, "interfaces in src/types.ts");
    expect(declared.sort()).toEqual(Object.keys(MODELS).sort());
  });

  it.each([
    ["AssetResolved", "status", "links", "Resolved"],
    ["OpenTarget", "kind", "opened", "OpenTarget"],
  ])("%s has the same variants in Rust and TypeScript", (ts, tag, file, en) => {
    const union = one(typesTs, new RegExp(`export type ${ts} =((?:\\s*\\| \\{[^}]*\\})+);`), `union ${ts}`);
    const src = withoutComments(read(`src-tauri/src/${file}.rs`));
    const at = new RegExp(`pub enum ${en} (\\{)`).exec(src);
    if (!at) throw new Error(`enum ${en} not found in ${file}.rs`);
    const variants = topLevel(balanced(src, at.index + at[0].length - 1).replace(/#\[[^\n]*\]/g, ""))
      .filter(Boolean)
      .map((v) => v.split(/[\s{]/)[0].toLowerCase());
    expect(many(union, new RegExp(`${tag}: "(\\w+)"`, "g"), `${tag} values`).sort()).toEqual(variants.sort());
  });
});
