/** 文档里的链接与路径。agent 和新贡献者都从文档进来，指向不存在的文件比没写更误导人。 */
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { files, read, readJson, ROOT } from "./source";

// CLAUDE.md 是各人本机的，不进仓库
const docs = [
  ...readdirSync(ROOT).filter((f) => f.endsWith(".md") && f !== "CLAUDE.md"),
  ...files("docs", /\.md$/),
];
const prose = (rel: string) => read(rel).replace(/^```[\s\S]*?^```/gm, "");
const headings = (rel: string) => [...prose(rel).matchAll(/^(#{1,4}) /gm)].map((m) => m[1].length);

describe("documentation", () => {
  it.each(docs)("%s has no broken relative links", (doc) => {
    const text = prose(doc).replace(/`[^`\n]*`/g, "");
    const targets = [
      ...[...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]),
      ...[...text.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]),
    ];
    const broken = targets
      .filter((t) => !/^(https?:|mailto:|#)/.test(t))
      // GitHub 的站内相对地址（../../issues、../../releases），不是仓库里的文件
      .filter((t) => !/^\.\.\/\.\.\//.test(t))
      .filter((t) => !existsSync(path.resolve(ROOT, path.dirname(doc), decodeURIComponent(t.split("#")[0]))));
    expect(broken).toEqual([]);
  });

  it.each(["AGENTS.md", "CONTRIBUTING.md", "CONTRIBUTING.zh-CN.md", "docs/ARCHITECTURE.md", "docs/QUALITY.md"])(
    "%s names only files that exist",
    (doc) => {
      const named = [...prose(doc).matchAll(/`((?:src|src-tauri|tests|e2e|scripts|docs|\.github)\/[\w./-]+\.\w+)`/g)].map((m) => m[1]);
      expect(named.filter((f) => !existsSync(path.join(ROOT, f)))).toEqual([]);
    },
  );

  it.each([
    ["README.md", "README.zh-CN.md"],
    ["README.md", "README.ja.md"],
    ["CONTRIBUTING.md", "CONTRIBUTING.zh-CN.md"],
  ])("%s and %s have the same sections", (source, translation) => {
    expect(headings(translation)).toEqual(headings(source));
  });

  it.each(["AGENTS.md", "CONTRIBUTING.md", "CONTRIBUTING.zh-CN.md", "docs/ARCHITECTURE.md", "docs/QUALITY.md"])(
    "%s mentions only pnpm scripts that exist",
    (doc) => {
      const { scripts } = readJson<{ scripts: Record<string, string> }>("package.json");
      const builtin = new Set(["install", "exec", "add", "audit"]);
      const used = [...read(doc).matchAll(/\bpnpm ([a-z][\w:-]*)/g)].map((m) => m[1]);
      expect(used.filter((s) => !builtin.has(s) && !(s in scripts))).toEqual([]);
    },
  );
});
