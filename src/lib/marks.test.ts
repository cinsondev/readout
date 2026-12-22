// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import type { Mark } from "../types";
import { buildRanges, marksMemo, selectionAnchor, selectionOverlaps, sortByPosition } from "./marks";

const mark = (line: number, text: string, offset = 0) =>
  ({ id: `${line}-${text}`, line, text, offset, color: "amber", createdAt: 0 }) as unknown as Mark;

let root: HTMLElement;
beforeEach(() => {
  root = document.createElement("div");
  root.innerHTML =
    '<p data-line="1">one <strong data-line="1">two</strong> three</p>' +
    '<p data-line="3">same word, same word</p>' +
    '<p data-line="9">same\nword</p>';
});

describe("buildRanges", () => {
  it("spans inline elements", () => {
    const { found, stale } = buildRanges(root, [mark(1, "one two three")]);
    expect(stale).toEqual([]);
    expect(found[0].range.toString()).toBe("one two three");
  });

  it("uses the offset to choose between repeated text", () => {
    const { found } = buildRanges(root, [mark(3, "same word", 11)]);
    expect(found[0].range.startOffset).toBe(11);
  });

  it("finds the nearest match after line numbers drift, ignoring soft breaks", () => {
    const { found } = buildRanges(root, [mark(12, "same word")]);
    expect(found[0].range.startContainer.parentElement?.dataset.line).toBe("9");
  });

  it("reports text that is gone instead of dropping it", () => {
    const { found, stale } = buildRanges(root, [mark(1, "missing")]);
    expect(found).toEqual([]);
    expect(stale).toHaveLength(1);
  });
});

/** 选中 [节点, 偏移] 到 [节点, 偏移]。 */
function select(start: [Node, number], end: [Node, number]) {
  const range = document.createRange();
  range.setStart(...start);
  range.setEnd(...end);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

describe("selection", () => {
  let first: HTMLElement, second: HTMLElement;
  beforeEach(() => {
    document.body.replaceChildren(root);
    [first, second] = root.children as unknown as HTMLElement[];
  });

  it("becomes an anchor that finds the same text again", () => {
    select([second.firstChild!, 11], [second.firstChild!, 20]);
    const anchor = selectionAnchor(root);
    expect(anchor).toMatchObject({ line: 3, text: "same word", offset: 11 });
    const { found } = buildRanges(root, [mark(3, "same word", 11)]);
    expect(found[0].range.startOffset).toBe(11);
  });

  it("can't span two paragraphs", () => {
    select([first.firstChild!, 0], [second.firstChild!, 4]);
    expect(selectionAnchor(root)).toBe("cross");
  });

  it("ignores the empty start of the next paragraph after a triple click", () => {
    select([first.firstChild!, 0], [second, 0]);
    expect(selectionAnchor(root)).toMatchObject({ line: 1, offset: 0 });
  });

  it("is ignored when empty or outside the document", () => {
    select([first.firstChild!, 1], [first.firstChild!, 1]);
    expect(selectionAnchor(root)).toBeNull();
    const outside = document.body.appendChild(document.createElement("p"));
    outside.textContent = "sidebar";
    select([outside.firstChild!, 0], [outside.firstChild!, 4]);
    expect(selectionAnchor(root)).toBeNull();
  });

  it("detects an existing highlight underneath", () => {
    const marks = [mark(3, "same word", 0)];
    select([second.firstChild!, 5], [second.firstChild!, 12]);
    expect(selectionOverlaps(root, marks)).toBe(true);
    select([second.firstChild!, 11], [second.firstChild!, 20]);
    expect(selectionOverlaps(root, marks)).toBe(false);
  });
});

describe("marksMemo", () => {
  it("notifies on every change and treats a blank note as no note", () => {
    let calls = 0;
    const stop = marksMemo.subscribe(() => calls++);
    const m = mark(1, "one");
    marksMemo.add("p", "a.md", m);
    marksMemo.update("p", "a.md", m.id, "blue", "  ");
    expect(marksMemo.get("p", "a.md")).toMatchObject([{ color: "blue", note: null }]);
    marksMemo.remove("p", "a.md", m.id);
    stop();
    marksMemo.add("p", "a.md", m);
    expect(calls).toBe(3);
  });

  it("returns the same empty list each time, or React would loop", () => {
    expect(marksMemo.get("p", "none.md")).toBe(marksMemo.get("p", "other.md"));
  });
});

it("sorts by position in the document, not by creation", () => {
  const sorted = sortByPosition([mark(9, "c"), mark(3, "b", 5), mark(3, "a", 1)]);
  expect(sorted.map((m) => m.text)).toEqual(["a", "b", "c"]);
});
