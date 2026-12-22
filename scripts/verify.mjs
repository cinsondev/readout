#!/usr/bin/env node
/**
 * 提交前的全部检查，一个入口。本地、git 钩子和 CI 跑的都是这里的命令，不会出现「CI 查了而本地不知道」。
 *
 *   pnpm verify                      全部
 *   pnpm verify --fast               几秒内能完成的那些（pre-push 用）
 *   pnpm verify --only lint,test     只跑指定的步骤
 *
 * 互不依赖的步骤并行，一次看到所有失败。同一条线里前一步失败，后面依赖它的就不跑。
 * 退出码：0 全部通过；1 有失败；2 参数错误。只依赖 Node 内置模块，CI 的 Rust 任务不用装前端依赖。
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const RUST = path.join(ROOT, "src-tauri");

/** 每个数组是一条线：线与线并行，线内按顺序（后一步要用前一步的产物，或会抢同一把 cargo 锁）。 */
const TRACKS = [
  [{ name: "typecheck", cmd: "pnpm -s typecheck", fast: true }],
  [{ name: "lint", cmd: "pnpm -s lint", fast: true }],
  [{ name: "test", cmd: "pnpm -s test", fast: true }],
  [
    { name: "build", cmd: "pnpm -s build" },
    { name: "bundle", cmd: "pnpm -s check:bundle", needs: "build" },
    { name: "e2e", cmd: "pnpm -s e2e", needs: "build" },
  ],
  [{ name: "fmt", cmd: "cargo fmt --all -- --check", cwd: RUST, fast: true }],
  [
    { name: "clippy", cmd: "cargo clippy --all-targets --locked -- -D warnings", cwd: RUST },
    { name: "cargo-test", cmd: "cargo test --locked", cwd: RUST },
  ],
  [{ name: "deny", cmd: "cargo deny --all-features check", cwd: RUST, optional: "cargo deny --version" }],
];
const ALL = TRACKS.flat();

function usage(message) {
  console.error(`${message}\nUsage: pnpm verify [--fast | --only ${ALL.map((s) => s.name).join(",")}]`);
  process.exit(2);
}

function selected(argv) {
  if (argv.length === 0) return ALL;
  if (argv.length === 1 && argv[0] === "--fast") return ALL.filter((s) => s.fast);
  if (argv.length === 2 && argv[0] === "--only") {
    const names = argv[1].split(",");
    const unknown = names.filter((n) => !ALL.some((s) => s.name === n));
    if (unknown.length) usage(`Unknown step: ${unknown.join(", ")}`);
    return ALL.filter((s) => names.includes(s.name));
  }
  return usage(`Unknown arguments: ${argv.join(" ")}`);
}

// 有些环境（pnpm 9 及以前）会把分隔用的 -- 一起传进来
const chosen = selected(process.argv.slice(2).filter((a) => a !== "--"));
const results = new Map();

function run(step) {
  return new Promise((resolve) => {
    const started = Date.now();
    const chunks = [];
    const child = spawn(step.cmd, { cwd: step.cwd ?? ROOT, shell: true });
    child.stdout.on("data", (d) => chunks.push(d));
    child.stderr.on("data", (d) => chunks.push(d));
    child.on("error", (e) => chunks.push(Buffer.from(`${e.message}\n`)));
    child.on("close", (code) => {
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      resolve({ status: code === 0 ? "passed" : "failed", seconds, output: Buffer.concat(chunks).toString() });
    });
  });
}

async function runTrack(track) {
  for (const step of track.filter((s) => chosen.includes(s))) {
    let result;
    if (step.needs && results.get(step.needs)?.status === "failed") {
      result = { status: "not run", note: `${step.needs} failed` };
    } else if (step.optional && spawnSync(step.optional, { shell: true, cwd: step.cwd }).status !== 0) {
      result = { status: "skipped", note: "cargo-deny is not installed; CI runs it. To run it here: cargo install --locked cargo-deny" };
    } else {
      result = await run(step);
    }
    results.set(step.name, result);
    if (result.status === "failed") console.log(`\n━━ ${step.name}: ${step.cmd}\n${result.output.trimEnd()}\n`);
    console.log(`${result.status.padEnd(8)} ${step.name.padEnd(11)} ${result.seconds ? `${result.seconds}s` : (result.note ?? "")}`);
  }
}

// tauri 的构建脚本要求 dist/ 存在，刚 clone 下来还没有
if (chosen.some((s) => s.cwd === RUST)) mkdirSync(path.join(ROOT, "dist"), { recursive: true });

await Promise.all(TRACKS.map(runTrack));

const by = (status) => chosen.filter((s) => results.get(s.name)?.status === status).map((s) => s.name);
const [failed, notRun, skipped] = [by("failed"), by("not run"), by("skipped")];
const parts = [`${by("passed").length} passed`];
if (failed.length) parts.push(`failed: ${failed.join(", ")}`);
if (notRun.length) parts.push(`not run: ${notRun.join(", ")}`);
if (skipped.length) parts.push(`skipped: ${skipped.join(", ")}`);
if (chosen.length < ALL.length) parts.push(`not selected: ${ALL.filter((s) => !chosen.includes(s)).map((s) => s.name).join(", ")}`);
console.log(`\n${failed.length ? "FAILED" : "OK"} (${parts.join("; ")})`);
process.exitCode = failed.length ? 1 : 0;
