import { afterEach, describe, expect, it } from "vitest";

import { joinNames, setLang, tr, type Message } from "./index";
import { zhCN } from "./zh-CN";

const SOURCES = import.meta.glob<string>(["../**/*.{ts,tsx}", "!../**/*.test.*", "!./zh-CN.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
});
const entries = Object.entries(zhCN);
const params = (s: string) => new Set([...s.matchAll(/\{(\d+)/g)].map((m) => m[1]));

describe("tr", () => {
  afterEach(() => setLang("en"));

  it("fills arguments and picks the plural form", () => {
    expect(tr("{0} {0|project|projects}", 1)).toBe("1 project");
    expect(tr("{0} {0|project|projects}", 0)).toBe("0 projects");
    setLang("zh-CN");
    expect(tr("{0} {0|project|projects}", 1)).toBe("1 个工程");
  });

  it("renders falsy arguments as empty and hides translator context", () => {
    expect(tr("Metadata{0}", false)).toBe("Metadata");
    expect(tr("Confirm##inline")).toBe("Confirm");
    setLang("zh-CN");
    expect(tr("Confirm##inline")).toBe("确认");
  });

  it("falls back to English for unknown languages", () => {
    setLang("fr");
    expect(tr("Copy")).toBe("Copy");
    expect(joinNames(["a", "b"])).toBe("a, b");
  });
});

describe("zh-CN pack", () => {
  it.each(entries)("uses the same arguments as the source: %s", (en, zh) => {
    expect(params(zh)).toEqual(params(en));
  });

  it("has no unused messages", () => {
    const code = Object.values(SOURCES).join("\n");
    const unused = (Object.keys(zhCN) as Message[]).filter((k) => !code.includes(JSON.stringify(k)));
    expect(unused).toEqual([]);
  });
});
