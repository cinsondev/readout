import { describe, expect, it } from "vitest";

import { excerptOf } from "./excerpt";

describe("excerptOf", () => {
  it("drops front matter, code, tables and the repeated title", () => {
    const text = "---\ntitle: T\n---\n# T\n\nT\n\n```js\ncode\n```\n\n| a |\n|---|\n\nFirst **bold** [link](x.md) `code`.\n";
    expect(excerptOf(text, "", "T").paras).toEqual(["First bold link code."]);
  });

  it("keeps snake_case and list items", () => {
    expect(excerptOf("- use snake_case_name\n- [x] _done_\n").paras).toEqual(["· use snake_case_name", "· done"]);
  });

  it("joins wrapped lines without a space between Chinese characters", () => {
    expect(excerptOf("第一行\n第二行").paras).toEqual(["第一行第二行"]);
    expect(excerptOf("one\ntwo").paras).toEqual(["one two"]);
  });

  it("starts at the linked section and stops at the next one of the same level", () => {
    const text = "---\na: 1\n---\n# Doc\n\nintro\n\n## Setup\n\nstep\n\n### Detail\n\nmore\n\n## Next\n\nno\n";
    expect(excerptOf(text, "setup")).toEqual({ paras: ["step", "more"], section: "Setup", line: 8 });
  });

  it("finds repeated, encoded and setext headings", () => {
    expect(excerptOf("## A\n\none\n\n## A\n\ntwo\n", "a-1").paras).toEqual(["two"]);
    expect(excerptOf("## 部署 流程\n\nx\n", encodeURIComponent("部署-流程")).section).toBe("部署 流程");
    expect(excerptOf("Intro\n===\n\nx\n", "intro")).toMatchObject({ section: "Intro", line: 1 });
  });

  it("does not take a comment in a code block for a heading", () => {
    expect(excerptOf("```sh\n# setup\n```\n\ntext\n", "setup").section).toBeNull();
  });

  it("falls back to the beginning, and survives a malformed escape", () => {
    expect(excerptOf("hello\n", "%E0%A4%A")).toEqual({ paras: ["hello"], section: null, line: 0 });
  });

  it("truncates long text", () => {
    const out = excerptOf("word ".repeat(400)).paras.join("");
    expect(out.length).toBeLessThanOrEqual(421);
    expect(out.endsWith("…")).toBe(true);
  });
});
