import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react()],

  build: {
    // shiki 的每种语言都是一个独立 chunk（cpp、emacs-lisp 这些能到 800 kB），
    // 但它们全部由 loadLanguage 动态 import，不进主包、不影响首屏。
    // 默认 500 kB 的阈值在这里只会刷出一屏无意义的告警。
    chunkSizeWarningLimit: 1200,
  },

  // 以下几项是配合 Tauri 的：
  // 不清屏，免得把 Rust 的编译错误刷掉
  clearScreen: false,
  // Tauri 认固定端口（tauri.conf.json 的 devUrl），端口被占就直接失败而不是悄悄换一个
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // Rust 侧的改动由 tauri dev 自己盯，Vite 不必跟着重载
      ignored: ["**/src-tauri/**"],
    },
  },
});
