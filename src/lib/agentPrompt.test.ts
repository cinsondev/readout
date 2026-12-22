// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import type { Mark } from "../types";
import { copyMark, formatBatch, marksItems } from "./agentPrompt";

vi.mock("../api", () => ({
  api: { docRefPath: vi.fn(() => Promise.resolve("/repo/a.md")), clipboardWrite: vi.fn(() => Promise.resolve()) },
  errText: String,
}));
vi.mock("../store", () => ({ useStore: { getState: () => ({ notify: () => {} }) } }));

const SOURCE = ["# Doc", "", "## Setup", "", "First **line**", "then the second", "and a third.", "", "- one", "- two"].join("\n");
const mark = (line: number, text: string, note: string | null = null): Mark => ({ id: text, line, text, note, color: "amber", createdAt: 0 });

let root: HTMLElement;
beforeEach(() => {
  vi.clearAllMocks();
  root = document.createElement("div");
  root.innerHTML =
    '<h1 data-line="1">Doc</h1><h2 data-line="3">Setup</h2>' +
    '<p data-line="5" data-line-end="7">First <strong data-line="5" data-line-end="5">line</strong>\nthen the second\nand a third.</p>' +
    '<ul data-line="9" data-line-end="10"><li data-line="9" data-line-end="9">one</li><li data-line="10" data-line-end="10">two</li></ul>';
});

describe("line numbers", () => {
  it.each([
    ["a single line inside a paragraph", mark(5, "the second"), 6, 6],
    ["text across lines and formatting", mark(5, "First line then the second"), 5, 6],
    ["a list item, not the start of the list", mark(9, "two"), 10, 10],
  ])("point at %s", (_, m, start, end) => {
    expect(marksItems(root, SOURCE, [m])[0].loc).toEqual({ start, end, section: ["Setup"] });
  });

  it("are missing when the text is gone", () => {
    expect(marksItems(root, SOURCE, [mark(5, "deleted words")])[0]).toMatchObject({ loc: null, hint: 5 });
  });
});

describe("copied text", () => {
  it("has the path, line, section, quote and note", async () => {
    copyMark(root, "p", "a.md", SOURCE, mark(5, "the second", "Why?"));
    await vi.waitFor(() => expect(api.clipboardWrite).toHaveBeenCalled());
    expect(vi.mocked(api.clipboardWrite).mock.calls[0][0]).toBe("/repo/a.md:6 (Setup)\n> the second\n\nNote: Why?");
  });

  it("lists lost highlights at the end instead of dropping them", () => {
    const items = marksItems(root, SOURCE, [mark(9, "two", "Rename"), mark(5, "deleted words")]);
    const out = formatBatch("a.md", items, "edit");
    expect(out).toContain("2 passages I marked in `a.md`");
    expect(out).toContain("### 1. line 10 · Setup\n> two\n\nNote: Rename");
    expect(out.indexOf("### 2. Originally near line 5")).toBeGreaterThan(out.indexOf("no longer in the current file"));
  });

  it("adds no instruction when only the context is wanted", () => {
    expect(formatBatch("a.md", [], "context")).toMatch(/^Below/);
    expect(formatBatch("a.md", [], "ask")).toContain("Do not change any files yet.");
  });
});
