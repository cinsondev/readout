/**
 * 每篇文档的阅读位置。内存里一份 Map 保证切回来立刻可用，
 * 落盘走 ui_state_patch 且去抖 —— 滚动事件太密，不能每次都写配置。
 *
 * 以 `projectId:rel` 为键，与 Rust 侧 `UiState.scroll_by_doc` 一一对应。
 */
import { api } from "../api";

const mem = new Map<string, number>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

const key = (pid: string, rel: string) => `${pid}:${rel}`;

export const scrollMemo = {
  /** 启动时用配置里的存量填充。 */
  seed(byDoc: Record<string, [string, number][]> | undefined) {
    if (!byDoc) return;
    for (const [pid, list] of Object.entries(byDoc)) {
      for (const [rel, top] of list) mem.set(key(pid, rel), top);
    }
  },

  get(pid: string, rel: string): number {
    return mem.get(key(pid, rel)) ?? 0;
  },

  /** 内存立刻更新，落盘去抖 600ms。persist=false 只记内存（临时查看的文档，id 重启即失效）。 */
  set(pid: string, rel: string, top: number, persist = true) {
    const k = key(pid, rel);
    const v = Math.max(0, Math.round(top));
    mem.set(k, v);
    if (!persist) return;
    const t = timers.get(k);
    if (t) clearTimeout(t);
    timers.set(
      k,
      setTimeout(() => {
        timers.delete(k);
        void api.uiStatePatch({ scrollTop: [pid, rel, v] });
      }, 600),
    );
  },

  /** 立刻把某篇的位置写盘（换文档 / 关窗前用），不等去抖。 */
  flush(pid: string, rel: string) {
    const k = key(pid, rel);
    const t = timers.get(k);
    if (!t) return;
    clearTimeout(t);
    timers.delete(k);
    void api.uiStatePatch({ scrollTop: [pid, rel, mem.get(k) ?? 0] });
  },
};
