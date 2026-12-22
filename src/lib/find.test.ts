// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { findRanges, type FindOptions } from "./find";

function find(html: string, query: string, opts?: FindOptions): string[] {
  const root = document.createElement("div");
  root.innerHTML = html;
  return findRanges(root, query, opts).map((r) => r.toString());
}

describe("findRanges", () => {
  it("ignores case unless asked", () => {
    expect(find("<p>Rust rust</p>", "RUST")).toEqual(["Rust", "rust"]);
    expect(find("<p>Rust rust</p>", "rust", { caseSensitive: true })).toEqual(["rust"]);
  });

  it("matches whole words", () => {
    expect(find("<p>cat concat cat_1 cat.</p>", "cat", { wholeWord: true })).toEqual(["cat", "cat"]);
  });

  it("supports regular expressions, and treats an unfinished one as no match", () => {
    expect(find("<p>v1 v22</p>", "v\\d+", { regex: true })).toEqual(["v1", "v22"]);
    expect(find("<p>v1</p>", "v(", { regex: true })).toEqual([]);
  });

  it("does not hang on a pattern that matches nothing", () => {
    expect(find("<p>abc</p>", "x*", { regex: true })).toEqual([]);
  });

  it("keeps offsets right when lowercasing changes the length", () => {
    // İ 转小写变成两个字符，按转换后的下标取会错位
    expect(find("<p>İstanbul abc</p>", "abc")).toEqual(["abc"]);
  });

  it("skips buttons and diagrams that are not document text", () => {
    expect(find('<div class="cb-bar">copy</div><div class="mermaid-box">copy</div><p>copy</p>', "copy")).toHaveLength(1);
  });
});
