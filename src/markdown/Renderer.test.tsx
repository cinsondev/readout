// @vitest-environment jsdom
/** 挂载的可能是陌生仓库，文档里的 HTML 不可信：这里守住 sanitize 白名单，改白名单时先看这几条。 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Renderer } from "./Renderer";

function render(text: string): HTMLElement {
  const el = document.createElement("div");
  el.innerHTML = renderToStaticMarkup(<Renderer text={text} doc={{ projectId: "p", rel: "docs/a.md" }} />);
  return el;
}

describe("untrusted HTML", () => {
  it("removes scripts, frames and styles together with their content", () => {
    const el = render("<script>alert(1)</script>\n\n<iframe src=\"https://example.com\"></iframe>\n\n<style>p{color:red}</style>\n\nok");
    expect(el.querySelector("script, iframe, style")).toBeNull();
    expect(el.textContent).not.toContain("alert(1)");
    expect(el.textContent).not.toContain("color:red");
    expect(el.textContent).toContain("ok");
  });

  it("removes event handlers and inline styles", () => {
    const el = render('<p onclick="alert(1)" style="position:fixed">x</p><img src="https://example.com/a.png" onerror="alert(1)">');
    expect(el.innerHTML).not.toMatch(/onclick|onerror|position:fixed/);
  });

  it("drops javascript: links in Markdown and HTML", () => {
    const el = render('[a](javascript:alert(1)) <a href="javascript:alert(1)">b</a> <a href="JaVaScRiPt:alert(1)">c</a>');
    expect(el.innerHTML.toLowerCase()).not.toContain("javascript:");
  });
});

describe("Markdown", () => {
  it("keeps allowed HTML and numbers lines for highlights", () => {
    const el = render("# Title\n\n<kbd>K</kbd>\n\ntext");
    expect(el.querySelector("kbd")?.textContent).toBe("K");
    expect(el.querySelector("h1")?.dataset.line).toBe("1");
    expect(el.querySelector("h1")?.id).toBe("title");
  });

  it("accepts unencoded spaces only when the target looks like a file", () => {
    expect(render("[doc](my file.md)").querySelector("a")).not.toBeNull();
    expect(render("[note](see below)").querySelector("a")).toBeNull();
  });
});
