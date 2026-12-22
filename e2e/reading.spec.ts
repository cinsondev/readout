import type { Page } from "@playwright/test";

import { expect, test } from "./test";

const body = ".markdown-body";

/** 图是异步画出来的，画完会把下面的内容往下推。点它下面的东西之前先等它，否则按下和松开之间目标可能已经挪走。 */
const diagramDrawn = (page: Page) => expect(page.locator(body).locator("svg").getByText("Gateway")).toBeVisible();

test("renders a document with a table, highlighted code and a diagram", async ({ app }) => {
  await app.open();
  const doc = app.page.locator(body);
  await expect(doc.getByRole("heading", { name: "Architecture overview" })).toBeVisible();
  await expect(doc.getByRole("cell", { name: "gateway" })).toBeVisible();
  // 高亮引擎是 WASM，图表往 SVG 里写 <style>，两者都要 CSP 放行
  await expect(doc.locator('pre.shiki span[style*="--shiki-dark"]').first()).toBeVisible();
  await expect(doc.locator("svg").getByText("Gateway")).toBeVisible();
});

test("does not run anything a document contains", async ({ app }) => {
  // 图片走 readout-asset 协议，浏览器里没有
  app.allowErrors(/Failed to load resource/);
  await app.open((fx) => {
    fx.docs["docs/architecture.md"] = [
      "# Untrusted",
      '<script>window.pwned = "script"</script>',
      '<img src="x.png" onerror="window.pwned = \'onerror\'">',
      '<iframe srcdoc="<script>parent.pwned = 1</script>"></iframe>',
      '<a href="javascript:window.pwned = 1">click me</a>',
      "<p onclick=\"window.pwned = 'onclick'\">paragraph</p>",
    ].join("\n\n");
  });
  const doc = app.page.locator(body);
  await doc.getByText("paragraph").click();
  await doc.getByText("click me").click();
  await expect(doc.locator("script, iframe, [onclick], [onerror]")).toHaveCount(0);
  expect(await app.page.evaluate(() => "pwned" in window)).toBe(false);
});

test("opens links in the right place", async ({ app }) => {
  await app.open();
  const doc = app.page.locator(body);
  await diagramDrawn(app.page);

  await doc.getByRole("link", { name: "our site" }).click();
  await expect.poll(async () => (await app.calls("plugin:opener|open_url")).map((c) => c.args.url)).toEqual(["https://example.com/atlas"]);
  await expect(app.page).toHaveURL("/");

  await doc.getByRole("link", { name: "setup script" }).click();
  await expect.poll(async () => (await app.calls("open_project_file")).map((c) => c.args.rel)).toEqual(["setup.command"]);

  await doc.getByRole("link", { name: "runbook" }).click();
  await expect(doc.getByRole("heading", { name: "Deployment runbook" })).toBeVisible();
});

test("finds text in the page", async ({ app }) => {
  await app.open();
  await expect(app.page.locator(body)).toContainText("PostgreSQL");
  await app.page.keyboard.press("ControlOrMeta+f");
  await app.page.locator(".findbar input").fill("rust");
  // 表格里两处；代码块右上角的语言名不算正文
  await expect(app.page.locator(".findbar-count")).toHaveText(/1\s*\/\s*2/);
});

test("saves a highlight", async ({ app }) => {
  await app.open();
  await diagramDrawn(app.page);
  await app.page.locator(body).getByText("PostgreSQL with daily backups.").dblclick({ position: { x: 20, y: 10 } });
  await app.page.getByRole("button", { name: "Highlight", exact: true }).click();
  await expect
    .poll(async () => (await app.calls("mark_add")).map((c) => (c.args.mark as { text: string }).text.trim()))
    .toEqual(["PostgreSQL"]);
});

test("shows an error when a document can't be read", async ({ app }) => {
  await app.open((fx) => {
    fx.fail.doc_read = "File not found: docs/architecture.md";
  });
  await expect(app.page.getByText("File not found: docs/architecture.md").first()).toBeVisible();
});

test("prepares a page for PDF export", async ({ app }) => {
  await app.open(undefined, () => {
    Object.assign(window, {
      __READOUT_PRINT__: { projectId: "p1", rel: "docs/architecture.md", memory: false, title: "Architecture overview", description: null },
    });
    // 真实环境里拍子由 Rust 打
    setInterval(() => (window as { __readoutPrintTick?: () => void }).__readoutPrintTick?.(), 100);
  });
  await expect(app.page.getByRole("heading", { name: "Architecture overview" })).toBeVisible();
  await expect.poll(async () => (await app.calls("print_ready")).map((c) => c.args.error), { timeout: 15_000 }).toEqual([null]);
  await expect(app.page.locator("svg").getByText("Gateway")).toBeVisible();
});
