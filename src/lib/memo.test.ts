import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import { readMemo } from "./readState";
import { scrollMemo } from "./scrollMemo";

vi.mock("../api", () => ({
  api: { uiStatePatch: vi.fn(() => Promise.resolve()), readStateUpdate: vi.fn(() => Promise.resolve()) },
}));
const patch = vi.mocked(api.uiStatePatch);
const read = vi.mocked(api.readStateUpdate);

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());

describe("scrollMemo", () => {
  it("remembers at once and saves only the last position", () => {
    scrollMemo.set("p", "a.md", 10);
    scrollMemo.set("p", "a.md", 20.6);
    expect(scrollMemo.get("p", "a.md")).toBe(21);
    expect(patch).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(patch.mock.calls).toEqual([[{ scrollTop: ["p", "a.md", 21] }]]);
  });

  it("saves immediately on flush, and only once", () => {
    scrollMemo.set("p", "b.md", 5);
    scrollMemo.flush("p", "b.md");
    vi.runAllTimers();
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it("does not save a temporary document", () => {
    scrollMemo.set("ext_1", "a.md", 5, false);
    scrollMemo.flush("ext_1", "a.md");
    vi.runAllTimers();
    expect(patch).not.toHaveBeenCalled();
  });

  it("starts from the saved configuration", () => {
    scrollMemo.seed({ q: [["x.md", 42]] });
    expect([scrollMemo.get("q", "x.md"), scrollMemo.get("q", "other.md")]).toEqual([42, 0]);
  });
});

describe("readMemo", () => {
  it("saves when progress crosses 10%, not on every scroll", () => {
    readMemo.update("p", "a.md", "reading", 0);
    vi.runAllTimers();
    readMemo.update("p", "a.md", "reading", 4);
    vi.runAllTimers();
    expect(read).toHaveBeenCalledTimes(1);
    readMemo.update("p", "a.md", "reading", 12);
    vi.runAllTimers();
    expect(read).toHaveBeenLastCalledWith("p", "a.md", "reading", 12);
  });

  it("never turns a finished document back to unfinished", () => {
    readMemo.update("p", "done.md", "done", 100);
    readMemo.update("p", "done.md", "reading", 3);
    expect(readMemo.get("p", "done.md")).toMatchObject({ status: "done", percent: 100 });
  });

  it("lists documents that were started, including names with a colon", () => {
    const st = (status: string, percent: number) => ({ status, percent, updatedAt: 1 });
    readMemo.seed({ r: [["a:b.md", st("reading", 30)], ["opened.md", st("reading", 0)], ["done.md", st("done", 100)]] });
    expect(readMemo.inProgress(new Set(["r"])).map((x) => x.rel)).toEqual(["a:b.md"]);
  });
});
