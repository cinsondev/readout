/** 用例一律从这里引 `test` / `expect`：自动断言（未捕获异常、控制台报错、CSP 拦截、未登记的命令）挂在这里。 */
import { test as base, expect, type Page } from "@playwright/test";

import { fixture, install, type Call, type Fixture } from "./backend";

interface App {
  page: Page;
  /** 打开应用。change 用来改这一条用例的数据。 */
  open(change?: (fx: Fixture) => void, before?: () => void): Promise<void>;
  /** 前端到此刻为止发出的某个命令 */
  calls(cmd: string): Promise<Call[]>;
  /** 预期会出现的控制台报错；没声明的一律算失败 */
  allowErrors(match: RegExp): void;
}

export const test = base.extend<{ app: App }>({
  app: async ({ page }, use) => {
    const errors: string[] = [];
    const allowed: RegExp[] = [];
    page.on("pageerror", (e) => errors.push(`Uncaught: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(`Console: ${m.text()}`);
    });
    await use({
      page,
      async open(change, before) {
        const fx = fixture();
        change?.(fx);
        await page.addInitScript(install, fx);
        if (before) await page.addInitScript(before);
        await page.goto("/");
      },
      calls: (cmd) => page.evaluate((c) => window.__calls.filter((x) => x.cmd === c), cmd),
      allowErrors: (m) => void allowed.push(m),
    });
    expect(errors.filter((e) => !allowed.some((m) => m.test(e)))).toEqual([]);
    expect(await page.evaluate(() => window.__unhandled ?? [])).toEqual([]);
  },
});

export { expect };
