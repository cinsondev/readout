import { describe, expect, it } from "vitest";

import { planTable, type HNode } from "./tableLayout";

const text = (value: string): HNode => ({ type: "text", value });
const el = (tagName: string, ...children: HNode[]): HNode => ({ type: "element", tagName, children });
const row = (tag: string, cells: (string | HNode)[]) =>
  el("tr", ...cells.map((c) => el(tag, typeof c === "string" ? text(c) : c)));
const table = (head: string[], ...body: (string | HNode)[][]) =>
  el("table", el("thead", row("th", head)), el("tbody", ...body.map((r) => row("td", r))));

describe("planTable", () => {
  it("keeps short label columns on one line and wraps prose", () => {
    const plan = planTable(table(["Area", "Notes"], ["规范管理", "x".repeat(200)]));
    expect(plan.cols).toEqual([{ kind: "short" }, { kind: "long", minEm: 12, wideEm: 36 }]);
    expect(plan).toMatchObject({ rows: 1, freeze: true, many: false });
  });

  it("counts Chinese characters as two columns", () => {
    expect(planTable(table(["字".repeat(10)])).cols[0].kind).toBe("short");
    expect(planTable(table(["a"], ["字".repeat(11)])).cols[0].kind).toBe("long");
  });

  it("wraps a long header over short cells", () => {
    expect(planTable(table(["h".repeat(40)], ["ok"])).cols[0]).toEqual({ kind: "head", minEm: 10 });
  });

  it("leaves room for inline code, which would otherwise break mid-word", () => {
    const code = el("code", text("src/markdown/TableLayoutViewer.tsx"));
    expect(planTable(table(["File"], [code])).cols[0].minEm).toBeGreaterThan(12);
  });

  it("measures the widest line of a cell with line breaks", () => {
    const cell = el("span", text("a".repeat(15)), el("br"), text("b".repeat(15)));
    expect(planTable(table(["H"], [cell])).cols[0].kind).toBe("short");
  });

  it("does not freeze a prose column, and offers full screen for wide tables", () => {
    expect(planTable(table(["A", "B"], ["x".repeat(99), "y"])).freeze).toBe(false);
    expect(planTable(table(["1", "2", "3", "4", "5", "6"])).many).toBe(true);
    expect(planTable(undefined).cols).toEqual([]);
  });
});
