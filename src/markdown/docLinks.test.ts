import { describe, expect, it } from "vitest";

import { buildDocIndex, matchDoc, namesFile } from "./docLinks";

const idx = buildDocIndex(["README.md", "docs/Guide.md", "docs/api/README.md"]);
const match = (rel: string) => matchDoc(rel, namesFile(rel), idx);

describe("matchDoc", () => {
  it("accepts the common ways to write a document link", () => {
    expect(match("docs/Guide.md")).toBe("docs/Guide.md");
    expect(match("docs/Guide")).toBe("docs/Guide.md");
    expect(match("docs/api")).toBe("docs/api/README.md");
    expect(match("docs/guide.md")).toBe("docs/Guide.md");
  });

  it("returns null for documents that do not exist", () => {
    expect(match("docs/nope.md")).toBeNull();
  });
});
