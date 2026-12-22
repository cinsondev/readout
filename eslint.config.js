/**
 * ESLint：只拦类型系统看不见、而在这个项目里代价很高的错误。格式不归它管。
 *
 * 项目规则都写在 PROJECT_RULES 里，报错信息要写明后果和改法 —— 读它的多半是 agent，只说「不允许」会被绕过去。
 * 每条规则在 tests/lint/rules.test.ts 里都有反例，证明它真的会报；加规则要同时加反例。
 */
import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

const FRESH_REFERENCE =
  "This selector returns a new array or object on every call. zustand v5 then sees a change on every render and loops forever. " +
  "Select the stable source and derive with useMemo, for example projectsOf(config, spaceId).";
const HARDCODED =
  "Hard-coded UI text stays in English for every user. Wrap it in tr(\"…\") and add the translation to src/i18n/zh-CN.ts.";

const UI_ATTRIBUTES = "/^(title|placeholder|alt|aria-label|aria-description)$/";
const STORE_SELECTOR = "CallExpression[callee.name='useStore'] > ArrowFunctionExpression";

const PROJECT_RULES = [
  {
    selector: "CallExpression[callee.name='useStore'][arguments.length=0]",
    message:
      "useStore() without a selector re-renders this component on every store change, including scrolling and dragging. Use useStore((s) => s.field).",
  },
  { selector: `${STORE_SELECTOR} > :matches(ArrayExpression, ObjectExpression).body`, message: FRESH_REFERENCE },
  {
    selector: `${STORE_SELECTOR} > CallExpression.body[callee.property.name=/^(filter|map|flatMap|slice|concat|sort|toSorted|keys|values|entries)$/]`,
    message: FRESH_REFERENCE,
  },
  {
    selector: `${STORE_SELECTOR} > LogicalExpression.body > :matches(ArrayExpression, ObjectExpression).right`,
    message: FRESH_REFERENCE,
  },
  { selector: "JSXText[value=/[A-Za-z\\u4e00-\\u9fff]{2,}/]", message: HARDCODED },
  {
    selector: `JSXAttribute[name.name=${UI_ATTRIBUTES}] > Literal[value=/[A-Za-z\\u4e00-\\u9fff]{2,}/]`,
    message: HARDCODED,
  },
  { selector: "Literal[value=/[\\u3400-\\u9fff]/]", message: HARDCODED },
  { selector: "TemplateElement[value.raw=/[\\u3400-\\u9fff]/]", message: HARDCODED },
  {
    selector: "Literal[value=/^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/]",
    message: "A raw color does not follow the dark theme. Define a token in src/styles/tokens.css and use var(--…).",
  },
  {
    selector: "MemberExpression[object.name='window'][property.name='open']",
    message: "Links from documents must leave the webview. Use openUrl() from @tauri-apps/plugin-opener.",
  },
];

const RAW_HTML = {
  selector:
    ":matches(JSXAttribute[name.name='dangerouslySetInnerHTML'], AssignmentExpression > MemberExpression.left[property.name=/^(innerHTML|outerHTML)$/], CallExpression[callee.property.name='insertAdjacentHTML'])",
  message:
    "Documents are untrusted, and raw HTML skips the sanitizer in Renderer.tsx. Render React elements instead. Only the Shiki and Mermaid components may do this, because those libraries produce the markup.",
};

const STORAGE = ["localStorage", "sessionStorage", "indexedDB"].map((name) => ({
  name,
  message:
    "Rust owns all persisted state. A second copy in the webview drifts from config.json. Add a field to UiState or Settings and save it through src/api.",
}));

const TAURI_CORE = {
  name: "@tauri-apps/api/core",
  message:
    "invoke is called only in src/api/index.ts, so the contract test can compare every command with Rust. Add a wrapper there. For asset URLs use assetUrl() from src/lib/path.ts.",
};

export default defineConfig(
  globalIgnores(["dist/", "coverage/", "src-tauri/", "vendor/", "e2e/.output/"]),
  { linterOptions: { reportUnusedDisableDirectives: "error" } },
  js.configs.recommended,

  {
    files: ["**/*.{ts,tsx}"],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { project: ["./tsconfig.json", "./tsconfig.node.json"], tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", caughtErrors: "none" }],
      // onClick={async () => …} 是正常写法；其余位置（forEach、条件判断）传 Promise 都是 bug
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: { attributes: false } }],
      // marksMemo.subscribe 这类对象字面量方法不用 this，传引用是 useSyncExternalStore 的标准写法
      "@typescript-eslint/unbound-method": "off",
      // 语法树节点的属性本来就是 unknown，String() 是刻意的兜底
      "@typescript-eslint/no-base-to-string": "off",
      // 边界处（YAML、hast）的 unknown 收窄已由 strict 管住，这条只在 JSON.parse 一类地方制造噪音
      "@typescript-eslint/no-unsafe-assignment": "off",
    },
  },

  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: { globals: globals.browser },
    plugins: { "react-hooks": reactHooks },
    rules: {
      // 只取这两条。插件 7.x 其余规则服务于 React Compiler，本项目没有用它；
      // 「渲染期更新 ref 保存最新回调」「切文档时在 effect 里重置状态」都是这里刻意的写法
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
      "no-restricted-syntax": ["error", ...PROJECT_RULES, RAW_HTML],
      "no-restricted-globals": ["error", ...STORAGE],
      "no-restricted-imports": ["error", { paths: [TAURI_CORE] }],
      // 调试输出不进仓库；真正的错误用 console.error / warn 留给用户贴进 issue
      "no-console": ["error", { allow: ["warn", "error"] }],
    },
  },
  // 下面三处是上述规则各自唯一的合法出口，加文件之前先想清楚为什么不能走已有的那个
  { files: ["src/api/index.ts", "src/lib/path.ts"], rules: { "no-restricted-imports": "off" } },
  {
    files: ["src/markdown/{CodeBlock,Mermaid,MermaidViewer}.tsx"],
    rules: { "no-restricted-syntax": ["error", ...PROJECT_RULES] },
  },
  { files: ["src/i18n/zh-CN.ts", "src/**/*.test.{ts,tsx}"], rules: { "no-restricted-syntax": "off" } },

  {
    files: ["*.{js,ts}", "scripts/**", "tests/**", "e2e/**"],
    languageOptions: { globals: globals.node },
  },
  // Rust 的 Error 序列化成裸字符串，假后端要抛一样的东西
  { files: ["e2e/backend.ts"], rules: { "@typescript-eslint/only-throw-error": "off" } },
);
