/**
 * 契约测试读源码用的小工具。
 *
 * 契约守的是「改了这里必须同步改那里」、而两边又没法互相 import 的事实。写法约定：
 *   - 用简单的正则从源文件里抠字面量，不复用被测代码的逻辑，免得同一个 bug 让两边一起错。
 *   - 抠不到就抛错。常量改名后正则匹配不到、断言却永远通过，是这类测试最常见的失效方式。
 *   - 失败信息写后果和改法。
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "../..");

export const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

export const readJson = <T>(rel: string): T => JSON.parse(read(rel)) as T;

/** 目录下（递归）的文件，返回相对仓库根、以 / 分隔的路径。 */
export function files(dir: string, match: RegExp): string[] {
  return readdirSync(path.join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .map((f) => `${dir}/${f.split(path.sep).join("/")}`)
    .filter((f) => match.test(f))
    .sort();
}

/** 恰好匹配一处，返回第一个捕获组。 */
export function one(text: string, re: RegExp, what: string): string {
  const all = [...text.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`))];
  if (all.length !== 1) {
    throw new Error(`Expected exactly one ${what}, found ${all.length}. If it was renamed or moved, update this contract test.`);
  }
  return all[0][1];
}

/** 全部匹配的第一个捕获组，至少要有一处。 */
export function many(text: string, re: RegExp, what: string): string[] {
  const all = [...text.matchAll(re)].map((m) => m[1]);
  if (all.length === 0) throw new Error(`Found no ${what}. If the syntax changed, update this contract test.`);
  return all;
}

export const strings = (text: string): string[] => [...text.matchAll(/"([^"]*)"/g)].map((m) => m[1]);

export const camel = (snake: string): string => snake.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

export const withoutComments = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

/** 从 open 处的括号起，取到与它配对的括号为止的内容（不含括号本身）。 */
export function balanced(text: string, open: number): string {
  const pairs: Record<string, string> = { "(": ")", "{": "}", "[": "]" };
  const start = text[open];
  const end = pairs[start];
  if (!end) throw new Error(`Expected an opening bracket, found ${JSON.stringify(start)}`);
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === start) depth++;
    else if (text[i] === end && --depth === 0) return text.slice(open + 1, i);
  }
  throw new Error(`Unbalanced ${start}`);
}

/** 按顶层逗号切开，括号与尖括号里的逗号不算。 */
export function topLevel(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const [i, ch] of [...text].entries()) {
    if ("({[<".includes(ch)) depth++;
    // `=>` 里的 > 不是括号
    else if (")}]".includes(ch) || (ch === ">" && text[i - 1] !== "=")) depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
