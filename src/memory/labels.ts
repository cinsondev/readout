/**
 * 记忆区的展示文案。类型、agent 的中文名只在这里定义，列表、正文、设置三处共用。
 */

import { tr } from "../i18n";

/** 记忆类型 → 标签文案与配色（CSS 修饰类）。没见过的类型原样显示。 */
const KIND: Record<string, { label: string; cls: string }> = {
  feedback: { label: tr("Conventions"), cls: "k-fb" },
  project: { label: tr("Progress"), cls: "k-pj" },
  reference: { label: tr("Reference"), cls: "k-rf" },
  user: { label: tr("About you"), cls: "k-us" },
  index: { label: tr("Index"), cls: "k-us" },
};

export function kindOf(kind: string) {
  return KIND[kind] ?? { label: kind || tr("Other"), cls: "k-us" };
}

/** 可扫描的 agent。claude 之外目前只认仓库里的说明文件。 */
export const AGENTS: { id: string; label: string; badge: string; where: string; note: string }[] = [
  {
    id: "claude",
    label: "Claude Code",
    badge: "CC",
    where: tr("~/.claude/projects/<project path>/memory · CLAUDE.md"),
    note: tr("Per-project auto memory + instruction files"),
  },
  { id: "codex", label: "Codex", badge: "CX", where: "AGENTS.md", note: tr("Instruction files only. Auto memory is stored in SQLite and is not read yet") },
  { id: "opencode", label: "OpenCode", badge: "OC", where: "AGENTS.md", note: tr("No auto memory, instruction files only") },
  { id: "gemini", label: "Gemini CLI", badge: "GM", where: "GEMINI.md", note: tr("No per-project auto memory") },
  { id: "cursor", label: "Cursor", badge: "CR", where: ".cursor/rules/*.mdc", note: tr("Rule files") },
];

export const AGENT_BADGE: Record<string, string> = Object.fromEntries(AGENTS.map((a) => [a.id, a.badge]));
export const AGENT_LABEL: Record<string, string> = Object.fromEntries(AGENTS.map((a) => [a.id, a.label]));
