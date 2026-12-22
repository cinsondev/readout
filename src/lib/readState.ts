/**
 * 已读状态的内存索引 + 落盘去抖。仿 scrollMemo。
 * 打开文档 → reading;滚到底 → done;done 不回退(Rust 侧保证)。
 * 跨过 10% 整数阈值才写一次,避免高频落盘。
 */
import { api } from "../api";
import type { ReadState } from "../types";

const mem = new Map<string, ReadState>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

const key = (pid: string, rel: string) => `${pid}:${rel}`;

export const readMemo = {
  /** 启动时用配置里的存量填充。 */
  seed(byDoc: Record<string, [string, ReadState][]> | undefined) {
    if (!byDoc) return;
    for (const [pid, list] of Object.entries(byDoc)) {
      for (const [rel, st] of list) mem.set(key(pid, rel), st);
    }
  },

  get(pid: string, rel: string): ReadState | null {
    return mem.get(key(pid, rel)) ?? null;
  },

  /** 某几个工程里还没读完、且真往下读过的文档（欢迎页的「继续阅读」）。
   *  只打开过、进度还是 0 的不算：那是点开看了一眼，不是「读到一半」。 */
  inProgress(pids: Set<string>): { pid: string; rel: string; state: ReadState }[] {
    const out: { pid: string; rel: string; state: ReadState }[] = [];
    for (const [k, st] of mem) {
      if (st.status !== "reading" || st.percent <= 0) continue;
      // 键是「pid:rel」，pid 里没有冒号（rel 里可能有），所以按第一个冒号切
      const i = k.indexOf(":");
      const pid = k.slice(0, i);
      if (pids.has(pid)) out.push({ pid, rel: k.slice(i + 1), state: st });
    }
    return out;
  },

  /** 进度跨过 10% 整数阈值才更新。 */
  update(pid: string, rel: string, status: string, percent: number) {
    const k = key(pid, rel);
    const cur = mem.get(k);
    if (cur) {
      // done 不回退
      if (cur.status === "done" && status !== "done") return;
      // 跨阈值才写
      const oldTick = Math.floor(cur.percent / 10);
      const newTick = Math.floor(percent / 10);
      mem.set(k, { status, percent, updatedAt: Math.floor(Date.now() / 1000) });
      if (status === "done" || newTick > oldTick) {
        schedule(pid, rel);
      }
      return;
    }
    mem.set(k, { status, percent, updatedAt: Math.floor(Date.now() / 1000) });
    schedule(pid, rel);
  },
};

function schedule(pid: string, rel: string) {
  const k = key(pid, rel);
  const t = timers.get(k);
  if (t) clearTimeout(t);
  timers.set(
    k,
    setTimeout(() => {
      timers.delete(k);
      void persist(pid, rel);
    }, 600),
  );
}

async function persist(pid: string, rel: string) {
  const st = mem.get(key(pid, rel));
  if (!st) return;
  try {
    await api.readStateUpdate(pid, rel, st.status, st.percent);
  } catch {
    /* 落盘失败保留内存,下次再试 */
  }
}
