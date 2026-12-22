import { readFileSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "vite";

const root = path.resolve(import.meta.dirname, "..");
const conf = JSON.parse(readFileSync(path.join(root, "src-tauri/tauri.conf.json"), "utf8")) as {
  app: { security: { csp: Record<string, string> } };
};

/**
 * 用构建产物起页面，并带上打包后应用的那份 CSP。
 * CSP 在 `tauri dev` 里不生效，只有这样才能在发版前发现「被 CSP 拦了」。
 */
export default defineConfig({
  root,
  preview: {
    headers: {
      "Content-Security-Policy": Object.entries(conf.app.security.csp)
        .map(([k, v]) => `${k} ${v}`)
        .join("; "),
    },
  },
});
