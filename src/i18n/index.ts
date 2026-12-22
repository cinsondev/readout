/**
 * 界面文案。源码里直接写英文原文：`tr("Open in {0}", editor)`，其他语言各一个语言包，按原文查表。
 *
 * 不引 i18n 库：需要的只有查表、占位符、英文单复数三件事，几十行就够；
 * 而「键 = 原文」让代码读得懂，也让漏译变成类型错误（见 `zh-CN.ts`）。
 *
 * 写法：
 *   - `{0}` 第几个参数。false / null / undefined 渲染成空串，方便写 `cond && tr("…")`。
 *   - `{0|item|items}` 按第 0 个参数是不是 1 选单复数。中文译文用不到。
 *   - `Confirm##inline` 双井号后面是给译者区分语境的标记，不显示。同一个英文在两处要译成不同中文时用。
 *
 * **语言在应用启动前定好，之后不变**（`main.tsx` 先 `setLang` 再加载 App）：
 * 很多文案写在模块顶层的常量表里，只在加载时求值一次。切语言因此是重新载入窗口，而不是逐个组件重渲染。
 */
import { zhCN } from "./zh-CN";

export type Lang = "en" | "zh-CN";
export type Message = keyof typeof zhCN;
type Arg = string | number | false | null | undefined;

const PACKS: Record<Lang, Record<Message, string> | null> = { en: null, "zh-CN": zhCN };

let lang: Lang = "en";

export function setLang(next: string): void {
  lang = next in PACKS ? (next as Lang) : "en";
  if (typeof document !== "undefined") document.documentElement.lang = lang;
}

export const getLang = (): Lang => lang;

export function tr(msg: Message, ...args: Arg[]): string {
  const text = PACKS[lang]?.[msg] ?? msg.replace(/##\w+$/, "");
  return text.replace(/\{(\d+)(?:\|([^|}]*)\|([^}]*))?\}/g, (_, i: string, one?: string, many?: string) => {
    const v = args[Number(i)];
    if (one !== undefined) return (v === 1 ? one : many) ?? "";
    return v === false || v === null || v === undefined ? "" : String(v);
  });
}

/** 把几个名字连成一句里的列举。 */
export const joinNames = (names: string[]): string => names.join(lang === "zh-CN" ? "、" : ", ");
