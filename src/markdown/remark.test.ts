/** 两个只改文本节点的 remark 插件，以及维基链接的目标解析。 */
import { describe, expect, it } from "vitest";

import { remarkLooseLinks } from "./looseLinks";
import { buildWikiIndex, remarkWikiLinks, resolveWiki } from "./wikiLinks";

interface Node {
  type: string;
  value?: string;
  url?: string;
  title?: string | null;
  children?: Node[];
}
function run(plugin: () => (tree: never) => void, ...children: Node[]): Node[] {
  const tree = { type: "root", children: [{ type: "paragraph", children }] };
  plugin()(tree as never);
  return tree.children[0].children;
}
const text = (value: string): Node => ({ type: "text", value });

describe("links with spaces", () => {
  it("become images and links", () => {
    const out = run(remarkLooseLinks, text('see ![shot](img/my shot.png "Title") and [plan](docs/my plan.md#a) end'));
    expect(out.map((n) => [n.type, n.url ?? n.value])).toEqual([
      ["text", "see "],
      ["image", "img/my shot.png"],
      ["text", " and "],
      ["link", "docs/my plan.md#a"],
      ["text", " end"],
    ]);
    expect(out[1].title).toBe("Title");
  });

  it("leave ordinary brackets and code alone", () => {
    expect(run(remarkLooseLinks, text("[note](see the next section)"))).toEqual([text("[note](see the next section)")]);
    const code: Node = { type: "inlineCode", value: "[a](b c.md)" };
    expect(run(remarkLooseLinks, code)).toEqual([code]);
  });
});

describe("wiki links", () => {
  it("are split out of the text, with an optional label", () => {
    const out = run(remarkWikiLinks, text("[[one]] and [[dir/two#part|Two]]."));
    expect(out.map((n) => [n.type, n.url ?? n.value, n.children?.[0].value])).toEqual([
      ["link", "one.md", "one"],
      ["text", " and ", undefined],
      ["link", "dir/two.md", "Two"],
      ["text", ".", undefined],
    ]);
  });

  it("are not nested inside another link", () => {
    const link: Node = { type: "link", url: "x", children: [text("[[one]]")] };
    expect(run(remarkWikiLinks, link)).toEqual([link]);
  });

  const index = buildWikiIndex(["a/Note.md", "b/note.md", "b/only.md", "c/x.md", "logo.png"]);
  it.each([
    ["the same folder first", "note", "b/x.md", { kind: "ok", rel: "b/note.md" }],
    ["a unique name anywhere", "only#part", "a/x.md", { kind: "ok", rel: "b/only.md" }],
    ["a path when given", "a/note.md", "c/x.md", { kind: "ok", rel: "a/Note.md" }],
    ["nothing when ambiguous", "note", "c/x.md", { kind: "ambiguous", candidates: ["a/Note.md", "b/note.md"] }],
    ["nothing when missing", "nope", "c/x.md", { kind: "missing" }],
    ["nothing for a bare anchor", "#part", "c/x.md", { kind: "missing" }],
  ])("resolve to %s", (_, target, from, expected) => {
    expect(resolveWiki(target, from, index)).toEqual(expected);
  });
});
