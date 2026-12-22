import type { Page } from "@playwright/test";

import { expect, test } from "./test";

test("searches the space and opens a result", async ({ app }) => {
  await app.open();
  await expect(app.page.locator(".markdown-body")).toBeVisible();
  await app.page.keyboard.press("ControlOrMeta+k");
  await app.page.locator("input:focus").fill("roll");
  await expect(app.page.getByText("Roll forward, never back.")).toBeVisible();
  await app.page.keyboard.press("Enter");
  await expect(app.page.getByRole("heading", { name: "Deployment runbook" })).toBeVisible();
  const [first] = await app.calls("search_docs");
  expect(first.args.spaceId).toBe("s1");
});

test("switches the theme and saves it", async ({ app }) => {
  await app.open();
  await expect(app.page.locator("html")).toHaveAttribute("data-theme", "light");
  await app.page.keyboard.press("ControlOrMeta+Comma");
  await app.page.getByRole("button", { name: "Dark", exact: true }).click();
  await expect(app.page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect((await app.calls("settings_patch")).map((c) => c.args.patch)).toEqual([{ theme: "dark" }]);
});

test("opens the project's README when no tab was open", async ({ app }) => {
  await app.open((fx) => {
    fx.config.uiState.tabs = [];
  });
  await expect(app.page.locator(".markdown-body")).toContainText("Start here.");
});

test("shows recent documents when the project has no README", async ({ app }) => {
  await app.open((fx) => {
    fx.config.uiState.tabs = [];
    fx.scan.entry = null;
  });
  await expect(app.page.getByText("Recently modified").first()).toBeVisible();
  await expect(app.page.locator(".markdown-body")).toHaveCount(0);
});

/** 每个主要界面：英文界面里没有漏译的中文，按钮文字没有被截断。 */
const SURFACES: Record<string, (p: Page) => Promise<void>> = {
  reading: async () => {},
  search: (p) => p.keyboard.press("ControlOrMeta+k"),
  switcher: (p) => p.keyboard.press("ControlOrMeta+o"),
  find: (p) => p.keyboard.press("ControlOrMeta+f"),
  highlights: (p) => p.keyboard.press("ControlOrMeta+Shift+m"),
  settings: async (p) => {
    await p.keyboard.press("ControlOrMeta+Comma");
    // 逐页走一遍，停在最后一页；中途的异常由 fixture 兜住
    for (const item of await p.locator(".st-nav-item").all()) await item.click();
  },
};

for (const lang of ["en", "zh-CN"] as const) {
  for (const [name, go] of Object.entries(SURFACES)) {
    test(`${name} is fully translated and fits (${lang})`, async ({ app }) => {
      await app.open((fx) => {
        fx.lang = lang;
      });
      await expect(app.page.locator("html")).toHaveAttribute("lang", lang);
      await expect(app.page.locator(".markdown-body h1")).toBeVisible();
      await go(app.page);
      const report = await app.page.evaluate(() => {
        const ui = [...document.querySelectorAll("body *")].filter((e) => !e.closest(".markdown-body"));
        const texts = ui.flatMap((e) => [
          ...[...e.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? ""),
          ...["title", "placeholder", "aria-label"].map((a) => e.getAttribute(a) ?? ""),
        ]);
        return {
          han: texts.filter((t) => /[\u4e00-\u9fff]/.test(t)),
          clipped: ui
            .filter((e) => e.matches("button, .st-nav-item, h2") && e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1)
            .map((e) => `${e.className}: ${e.textContent}`),
        };
      });
      expect(report.clipped).toEqual([]);
      if (lang === "en") expect(report.han.filter((t) => t !== "简体中文")).toEqual([]);
      else expect(report.han.length).toBeGreaterThan(0);
    });
  }
}

test("saves a dragged column width as whole pixels", async ({ app }) => {
  await app.open();
  const list = app.page.locator(".col-list");
  await expect(list).toHaveCSS("width", "280px");
  const box = (await app.page.locator(".side .resizer").boundingBox())!;
  const x = box.x + box.width / 2;
  // 指针坐标在高分屏上带小数。Rust 只收整数，小数会让整次保存被拒，下次打开还是老宽度
  await app.page.mouse.move(x, 400);
  await app.page.mouse.down();
  await app.page.mouse.move(x - 40.4, 400, { steps: 3 });
  await app.page.mouse.up();
  await expect
    .poll(async () => (await app.calls("ui_state_patch")).flatMap((c) => (c.args.patch as { columnWidths?: number[] }).columnWidths ?? []))
    .toEqual([160, 240]);
  await expect(list).toHaveCSS("width", "240px");
});

test("restores the saved column width", async ({ app }) => {
  await app.open((fx) => {
    fx.config.uiState.columnWidths = [160, 236];
  });
  await expect(app.page.locator(".col-list")).toHaveCSS("width", "236px");
});
