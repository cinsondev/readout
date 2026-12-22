/**
 * 时间与标题的展示格式。都是纯函数，不碰 store。
 * 同一个时间戳有三种写法，是因为各处留给它的宽度与要回答的问题不同：
 * 整句的相对时间（`relTime`）、窄栏行尾的短写（`relTimeShort`）、列表第二行按远近变粒度的（`listTime`）。
 */

import { getLang, tr } from "../i18n";

/** 相对时间：「3 天前」比「2026-08-26」更快判断新旧。 */
export function relTime(unixSec: number): string {
  if (!unixSec) return "";
  const diff = Date.now() / 1000 - unixSec;
  if (diff < 60) return tr("just now");
  if (diff < 3600) return tr("{0} {0|minute|minutes} ago", Math.floor(diff / 60));
  if (diff < 86400) return tr("{0} {0|hour|hours} ago", Math.floor(diff / 3600));
  if (diff < 86400 * 30) return tr("{0} {0|day|days} ago", Math.floor(diff / 86400));
  if (diff < 86400 * 365) return tr("{0} {0|month|months} ago", Math.floor(diff / 86400 / 30));
  return tr("{0} {0|year|years} ago", Math.floor(diff / 86400 / 365));
}

/** 绝对时间，给相对时间的 tooltip 用。 */
export function absTime(unixSec: number): string {
  if (!unixSec) return "";
  const d = new Date(unixSec * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 相对路径的目录部分，用于列表条目的位置一栏。顶层文件返回空串。 */
export function dirOf(rel: string): string {
  const i = rel.lastIndexOf("/");
  return i < 0 ? "" : rel.slice(0, i);
}

/**
 * 短相对时间：给窄栏里单行条目的行尾用（现在是记忆列表）。「3 天前」在窄栏里要占四五个字宽，
 * 和标题抢地方；开发工具常见的 5m / 3h / 2w 一眼能比新旧，完整时间放悬停提示。
 */
export function relTimeShort(unixSec: number): string {
  if (!unixSec) return "";
  const diff = Date.now() / 1000 - unixSec;
  if (diff < 60) return tr("now");
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)}d`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400 / 7)}w`;
  if (diff < 86400 * 365) return `${Math.floor(diff / 86400 / 30)}mo`;
  return `${Math.floor(diff / 86400 / 365)}y`;
}

/**
 * 列表第二行的修改时间。两行条目里时间有自己的位置，不必压成 2w：
 * 「2w」在一屏都是两周内改过的清单里每行都一样，等于没说；具体到哪天才分得出先后。
 * 越近越细：今天给钟点，一周内给星期，今年给月日，更早给年月。
 */
export function listTime(unixSec: number, now = Date.now()): string {
  if (!unixSec) return "";
  const t = new Date(unixSec * 1000);
  const n = new Date(now);
  const diff = now / 1000 - unixSec;
  const p = (x: number) => String(x).padStart(2, "0");
  if (diff < 60) return tr("just now");
  if (diff < 3600) return tr("{0} {0|minute|minutes} ago", Math.floor(diff / 60));
  const day0 = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime() / 1000;
  if (unixSec >= day0) return `${p(t.getHours())}:${p(t.getMinutes())}`;
  if (unixSec >= day0 - 86400) return tr("Yesterday");
  const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(getLang(), o).format(t);
  if (unixSec >= day0 - 86400 * 6) return fmt({ weekday: "short" });
  // 中文的 short 月份写作「12月」，long 才带得出「12月22日」；英文 long 又太占宽度
  const month = getLang() === "zh-CN" ? "long" : "short";
  if (t.getFullYear() === n.getFullYear()) return fmt({ month, day: "numeric" });
  return fmt({ year: "numeric", month });
}

/** 按字形簇切：emoji 的代理对、ZWJ 组合都不能从中间切开，否则末段开头是一个乱码方块。 */
const segmenter: { segment(s: string): Iterable<{ segment: string }> } | null =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new (Intl as unknown as { Segmenter: new () => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter()
    : null;

function graphemes(s: string): string[] {
  // 退路用 Array.from：至少按码点切，代理对不会被拆开
  return segmenter ? Array.from(segmenter.segment(s), (x) => x.segment) : Array.from(s);
}

/** 末段宜从这些字符处起头：「（2026 年度汇总）」比「026 年度汇总）」好认 */
const SEPARATORS = new Set([" ", "-", "_", "—", "·"]);
const TAIL_OPENERS = new Set(["（", "(", "【", "[", "「", "《", "-", "_", "·", "：", ":", " ", "—"]);

/**
 * 「中间省略」用的拆分：返回 [可收缩的前段, 固定显示的末段]。
 * 同前缀的长标题（「XX 统计报告（2026 Q1）」「…（2026 Q2）」）尾部截断后长得一模一样，
 * 区分它们的信息几乎总在末尾。短标题返回 [text, ""]，调用方照常渲染一段。
 */
export function splitTail(text: string, tail = 8): [string, string] {
  const g = graphemes(text);
  if (g.length <= tail + 4) return [text, ""];
  let cut = g.length - tail;
  // 在默认切点附近找一个自然边界，末段长度控制在 tail-2 … tail+4 之间
  for (let i = g.length - tail - 4; i <= g.length - tail + 2; i++) {
    if (i > 0 && TAIL_OPENERS.has(g[i])) {
      cut = i;
      break;
    }
  }
  // 空格、连字符这类分隔符留在前段末尾，末段从实词开始（「 - storage」→「storage」）
  while (cut < g.length - 1 && SEPARATORS.has(g[cut])) cut++;
  return [g.slice(0, cut).join(""), g.slice(cut).join("")];
}
