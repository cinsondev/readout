import React from "react";
import ReactDOM from "react-dom/client";

import { api } from "./api";
import { setLang } from "./i18n";
import type { PrintSpec } from "./types";
import "./styles/global.css";

// 导出 PDF 的打印窗口与主窗口加载同一个页面，Rust 建窗口时经 initialization_script 塞进要渲染的那篇。
// 有它就只渲染那一篇，不启动主界面（不读标签、不扫工程、不挂快捷键）
const printSpec = (window as { __READOUT_PRINT__?: PrintSpec }).__READOUT_PRINT__;

async function start() {
  // 语言必须先定下来再加载界面：很多文案在模块顶层就求值了（见 i18n/index.ts），所以下面都用动态 import。
  // 问不到就用英文，不拦启动 —— 浏览器里单跑 vite 时 invoke 本来就会失败
  setLang(await api.uiLanguage().catch(() => "en"));

  const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);
  if (printSpec) {
    const { PrintView } = await import("./print/PrintView");
    // 不包 StrictMode：开发时它让副作用跑两遍，渲染完成的信号也会发两次
    root.render(<PrintView spec={printSpec} />);
    return;
  }
  const [{ default: App }, { ErrorBoundary }] = await Promise.all([import("./App"), import("./ui/ErrorBoundary")]);
  root.render(
    <React.StrictMode>
      <ErrorBoundary scope="app">
        <App />
      </ErrorBoundary>
    </React.StrictMode>,
  );
}

void start();
