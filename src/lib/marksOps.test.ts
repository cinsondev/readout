// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import type { Mark } from "../types";
import { marksMemo } from "./marks";
import { removeMark, updateMark } from "./marksOps";

const notify = vi.hoisted(() => vi.fn());
vi.mock("../api", () => ({
  api: { markUpdate: vi.fn(() => Promise.resolve()), markRemove: vi.fn(() => Promise.resolve()) },
  errText: String,
}));
vi.mock("../store", () => ({ useStore: { getState: () => ({ notify }) } }));
// jsdom 没有 CSS.highlights，画高亮由 e2e 覆盖
vi.stubGlobal("CSS", {});

const original: Mark = { id: "m", line: 1, text: "x", color: "amber", note: "keep me", createdAt: 0 };
const root = document.createElement("div");

beforeEach(() => {
  vi.clearAllMocks();
  marksMemo.seed({ p: [["a.md", [original]]] });
});

describe("when saving fails", () => {
  it("restores the color and note, and says why", async () => {
    vi.mocked(api.markUpdate).mockRejectedValueOnce("disk full");
    const pending = updateMark(root, "p", "a.md", original, "blue", "new");
    expect(marksMemo.get("p", "a.md")[0]).toMatchObject({ color: "blue", note: "new" });
    await pending;
    expect(marksMemo.get("p", "a.md")).toEqual([original]);
    expect(notify).toHaveBeenCalledWith("disk full");
  });

  it("brings back a removed highlight", async () => {
    vi.mocked(api.markRemove).mockRejectedValueOnce("disk full");
    await removeMark(root, "p", "a.md", original);
    expect(marksMemo.get("p", "a.md")).toEqual([original]);
  });
});

it("keeps the change when saving works", async () => {
  await removeMark(root, "p", "a.md", original);
  expect(marksMemo.get("p", "a.md")).toEqual([]);
  expect(notify).not.toHaveBeenCalled();
});
