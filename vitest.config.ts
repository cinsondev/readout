import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      // 只统计纯逻辑。组件、store 与依赖布局的代码由 e2e 覆盖，算进来只会逼人写 mock 测 mock 的用例。
      // include 里的文件即使没有任何测试加载，也按 0% 计入 —— 往这些目录加模块要同时加单测
      include: ["src/lib/**/*.ts", "src/markdown/**/*.ts", "src/i18n/index.ts"],
      exclude: [
        "**/*.test.*",
        "**/*.tsx",
        // React 钩子与要真实布局 / WASM 的部分
        "src/lib/useDelayedFlag.ts",
        "src/lib/fold.ts",
        "src/markdown/highlighter.ts",
        "src/markdown/mermaidRender.ts",
      ],
      reporter: ["text", "html"],
      thresholds: { lines: 85, branches: 75 },
    },
  },
});
