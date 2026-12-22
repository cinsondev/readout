import { describe, expect, it } from "vitest";

import { fileStem, isExternal, isLocalAbsolute, linkPath, nativeRel, resolveRel } from "./path";

describe("linkPath", () => {
  it("drops the anchor and query, then decodes", () => {
    expect(linkPath("docs/%E9%83%A8%E7%BD%B2.md#step")).toBe("docs/部署.md");
    expect(linkPath("a.md?raw=1")).toBe("a.md");
  });

  it("decodes before converting backslashes", () => {
    expect(linkPath("..%5Cimg%5Ca.png")).toBe("../img/a.png");
  });

  it("keeps malformed escapes as they are", () => {
    expect(linkPath("100%.md")).toBe("100%.md");
  });
});

describe("resolveRel", () => {
  it("resolves against the current document, or the root for a leading slash", () => {
    expect(resolveRel("docs/guide/a.md", "../b.md")).toBe("docs/b.md");
    expect(resolveRel("docs/a.md", "/README.md")).toBe("README.md");
    expect(resolveRel("a.md", "./img/x.png")).toBe("img/x.png");
  });
});

describe("absolute and external targets", () => {
  it("treats drive letters and file: as local, not as protocols", () => {
    for (const p of ["C:\\a.png", "C:%5Ca.png", "file:///a.png", "\\\\server\\a.png"]) {
      expect(isLocalAbsolute(p), p).toBe(true);
      expect(isExternal(p), p).toBe(false);
    }
  });

  it("recognizes real protocols", () => {
    expect(isExternal("https://example.com")).toBe(true);
    expect(isExternal("mailto:a@example.com")).toBe(true);
    expect(isExternal("docs/a.md")).toBe(false);
  });
});

it("fileStem drops only the last extension, and keeps dotfiles", () => {
  expect(["docs/a.b.md", "README", ".env"].map(fileStem)).toEqual(["a.b", "README", ".env"]);
});

it("nativeRel shows the separators of the project's platform", () => {
  expect(nativeRel("C:\\code\\atlas", "docs/a.md")).toBe("docs\\a.md");
  expect(nativeRel("/code/atlas", "docs/a.md")).toBe("docs/a.md");
});
