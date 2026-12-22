#!/usr/bin/env node
/**
 * 启动要加载的 JS 有多大（gzip）。先跑 `pnpm build`。
 *
 * mermaid 与各语言的语法包都靠动态 import 留在启动路径之外，随手写成静态 import 就会让冷启动多解析几 MB，
 * 而功能一切正常，没有别的检查会报。所以这里沿静态 import 从入口走一遍，只算真正会被立刻加载的。
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

// 2026-12 实测约 290，留一成多的余量
const LIMIT_KB = 330;
const root = path.resolve(import.meta.dirname, "..");
const assets = path.join(root, "dist/assets");

let html;
try {
  html = readFileSync(path.join(root, "dist/index.html"), "utf8");
} catch {
  console.error("dist/ not found. Run `pnpm build` first.");
  process.exit(2);
}

const entry = /src="\/assets\/([^"]+\.js)"/.exec(html)?.[1];
// 入口动态加载 App（先定语言，见 main.tsx），所以 App 也算启动路径
const app = readdirSync(assets).filter((f) => /^App-.*\.js$/.test(f));
if (!entry || app.length !== 1) {
  console.error(`Could not find the entry and App chunks in dist/ (entry: ${entry}, App: ${app.join(", ") || "none"}). Update scripts/check-bundle.mjs.`);
  process.exit(2);
}

const seen = new Map();
const queue = [entry, app[0]];
while (queue.length) {
  const file = queue.pop();
  if (seen.has(file)) continue;
  const code = readFileSync(path.join(assets, file), "utf8");
  seen.set(file, gzipSync(code).length / 1024);
  for (const m of code.matchAll(/(?:from|import)\s*"\.\/([^"]+\.js)"/g)) queue.push(m[1]);
}

const total = [...seen.values()].reduce((a, b) => a + b, 0);
for (const [file, kb] of [...seen].sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(`${kb.toFixed(1).padStart(8)} kB  ${file}`);
console.log(`Startup JS: ${total.toFixed(1)} kB gzip in ${seen.size} files (limit ${LIMIT_KB} kB)`);
if (total > LIMIT_KB) {
  console.error(
    "Startup got heavier. Check for a new static import of mermaid, a Shiki language or another large library, and load it with import(). " +
      "If the growth is justified, raise LIMIT_KB in scripts/check-bundle.mjs and say why in the pull request.",
  );
  process.exit(1);
}
