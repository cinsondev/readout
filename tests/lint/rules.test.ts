/**
 * 证明 eslint.config.js 里的项目规则真的会报错。
 *
 * 选择器写错一个字、files 路径没匹配上，规则就静默失效，而 `pnpm lint` 照样是绿的。
 * 这里用真实配置去查反例，并且要求每条规则都至少被一个反例命中。
 */
import { ESLint, Linter } from "eslint";
import tseslint from "typescript-eslint";
import { beforeAll, describe, expect, it } from "vitest";

const RULES = ["no-restricted-syntax", "no-restricted-globals", "no-restricted-imports", "no-console"];
const linter = new Linter();
const configs = new Map<string, Linter.RulesRecord>();
const hit = new Set<string>();

/** 取该路径上生效的真实规则。反例文件不在磁盘上，所以不走需要类型信息的解析。 */
async function rulesAt(path: string): Promise<Linter.RulesRecord> {
  const cached = configs.get(path);
  if (cached) return cached;
  const config = (await new ESLint().calculateConfigForFile(path)) as { rules: Linter.RulesRecord };
  const rules = Object.fromEntries(RULES.map((r) => [r, config.rules[r] ?? "off"]));
  configs.set(path, rules);
  return rules;
}

async function lint(code: string, path = "src/panes/Welcome.tsx"): Promise<string[]> {
  const messages = linter.verify(
    code,
    { files: ["**/*.tsx", "**/*.ts"], languageOptions: { parser: tseslint.parser }, rules: await rulesAt(path) },
    { filename: path },
  );
  for (const m of messages) hit.add(m.message);
  return messages.map((m) => (m.fatal ? `parse error: ${m.message}` : (m.ruleId ?? "unknown")));
}

const SYNTAX = "no-restricted-syntax";
const BAD: [name: string, code: string, rule: string][] = [
  ["the whole store", "const s = useStore();", SYNTAX],
  ["a filtered array", "const p = useStore((s) => s.projects.filter((x) => x.id));", SYNTAX],
  ["Object.values", "const p = useStore((s) => Object.values(s.map));", SYNTAX],
  ["an object literal", "const p = useStore((s) => ({ a: s.a }));", SYNTAX],
  ["an array literal", "const p = useStore((s) => [s.a, s.b]);", SYNTAX],
  ["a fresh fallback", "const p = useStore((s) => s.tabs ?? []);", SYNTAX],
  ["English JSX text", "const a = <p>Open file</p>;", SYNTAX],
  ["an English tooltip", 'const a = <p title="Open file" />;', SYNTAX],
  ["Chinese in a string", 'const a = "打开";', SYNTAX],
  ["Chinese in a template", "const a = `打开 ${name}`;", SYNTAX],
  ["a raw color", 'const a = "#ff0000";', SYNTAX],
  ["window.open", 'window.open("https://example.com");', SYNTAX],
  ["dangerouslySetInnerHTML", "const a = <p dangerouslySetInnerHTML={x} />;", SYNTAX],
  ["innerHTML", "el.innerHTML = x;", SYNTAX],
  ["insertAdjacentHTML", 'el.insertAdjacentHTML("beforeend", x);', SYNTAX],
  ["localStorage", 'localStorage.setItem("a", "b");', "no-restricted-globals"],
  ["sessionStorage", 'sessionStorage.getItem("a");', "no-restricted-globals"],
  ["indexedDB", 'indexedDB.open("a");', "no-restricted-globals"],
  ["invoke outside src/api", 'import { invoke } from "@tauri-apps/api/core";', "no-restricted-imports"],
  ["console.log", 'console.log("x");', "no-console"],
];

const GOOD: [name: string, code: string, path?: string][] = [
  ["a plain selector", "const a = useStore((s) => s.tabs);"],
  ["a scalar computed in the selector", "const a = useStore((s) => s.tabs.some((t) => t.id));"],
  ["translated text", 'const a = <p title={tr("Open file")}>{tr("Open file")}</p>;'],
  ["symbols and separators", "const a = <p>·</p>;"],
  ["an issue reference", 'const a = "#section-one";'],
  ["invoke in src/api", 'import { invoke } from "@tauri-apps/api/core";', "src/api/index.ts"],
  ["Shiki output in CodeBlock", "const a = <p dangerouslySetInnerHTML={x} />;", "src/markdown/CodeBlock.tsx"],
  ["Chinese in the language pack", 'const a = "打开";', "src/i18n/zh-CN.ts"],
];

describe("project lint rules", () => {
  beforeAll(() => rulesAt("src/panes/Welcome.tsx"), 30_000);

  it.each(BAD)("reports %s", async (_, code, rule) => {
    expect(await lint(code)).toEqual([rule]);
  });

  it.each(GOOD)("allows %s", async (_, code, path) => {
    expect(await lint(code, path)).toEqual([]);
  });

  it("still applies the other rules where raw HTML is allowed", async () => {
    expect(await lint("const s = useStore();", "src/markdown/Mermaid.tsx")).toEqual([SYNTAX]);
  });

  it("has a failing example for every rule", async () => {
    const [, ...entries] = (await rulesAt("src/panes/Welcome.tsx"))[SYNTAX] as [string, ...{ message: string }[]];
    expect(entries.map((e) => e.message).filter((m) => !hit.has(m))).toEqual([]);
  });
});
