import { defineConfig, devices } from "@playwright/test";

const PORT = 4319;

export default defineConfig({
  testDir: ".",
  outputDir: ".output",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // 不自动重试：偶发失败要查原因，重试只会把它藏起来
  retries: 0,
  timeout: 20_000,
  expect: { timeout: 5_000 },
  reporter: process.env.CI ? [["list"], ["github"]] : [["line"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    viewport: { width: 1280, height: 820 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  // WebKit 对应 macOS / Linux 的 webview，Chromium 对应 Windows 的 WebView2
  projects: [
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1280, height: 820 } } },
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 820 } } },
  ],
  webServer: {
    command: `pnpm exec vite preview -c e2e/preview.config.ts --port ${PORT} --strictPort`,
    cwd: "..",
    port: PORT,
    reuseExistingServer: false,
  },
});
