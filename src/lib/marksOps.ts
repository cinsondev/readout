/**
 * 高亮的写操作：内存即时改、重画、落盘，失败回滚并提示。
 * 批注气泡和标注面板都要做同样的事，放一处免得两边的回滚逻辑各写一份然后慢慢分叉。
 */
import { tr } from "../i18n";
import { api, errText } from "../api";
import { useStore } from "../store";
import type { Mark } from "../types";
import { marksMemo, paintMarks } from "./marks";

const toast = (e: unknown) => useStore.getState().notify(errText(e));

export async function updateMark(
  root: HTMLElement,
  pid: string,
  rel: string,
  mark: Mark,
  color: string,
  note: string | null,
): Promise<void> {
  marksMemo.update(pid, rel, mark.id, color, note);
  paintMarks(root, marksMemo.get(pid, rel));
  try {
    await api.markUpdate(pid, rel, mark.id, color, note);
  } catch (e) {
    marksMemo.update(pid, rel, mark.id, mark.color, mark.note ?? null);
    paintMarks(root, marksMemo.get(pid, rel));
    toast(e);
  }
}

export async function removeMark(root: HTMLElement, pid: string, rel: string, mark: Mark) {
  marksMemo.remove(pid, rel, mark.id);
  paintMarks(root, marksMemo.get(pid, rel));
  try {
    await api.markRemove(pid, rel, mark.id);
  } catch (e) {
    marksMemo.add(pid, rel, mark);
    paintMarks(root, marksMemo.get(pid, rel));
    toast(e);
  }
}

/** 批量删除（清理失效项）。逐条落盘，哪条失败哪条回滚。 */
export async function removeMarks(root: HTMLElement, pid: string, rel: string, marks: Mark[]) {
  for (const m of marks) await removeMark(root, pid, rel, m);
}

export async function copyText(text: string) {
  try {
    await api.clipboardWrite(text);
    useStore.getState().notify(tr("Copied"));
  } catch (e) {
    toast(e);
  }
}
