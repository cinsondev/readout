/**
 * 设置弹框（⌘,）。
 *
 * 配置模型里字号、正文宽度、排除目录这些字段早就有，只是一直没有界面 ——
 * 阅读器最基本的舒适度开关不该要求用户去改 JSON。
 *
 * 每个控件改完立刻落盘，没有「保存」按钮：设置项彼此独立，
 * 攒到一起再保存只会让人忘了哪些改过。
 *
 * 左右分栏：左边分类、右边只放当前分类。记忆相关的设置一多，单列长卷要滚很久才找得到；
 * 停在哪一类只记在组件里（弹框关了组件不卸载），重开仍在原处，不落盘。
 */
import { tr } from "../i18n";
import { useEffect, useState, type ReactNode } from "react";
import { Bot, Brain, FolderSearch, ListTree, Palette, SquarePen, type LucideIcon } from "lucide-react";
import { ICON_LG } from "../ui/iconSize";
import { api, errText } from "../api";
import { FONT_MAX, FONT_MIN } from "../lib/fontZoom";
import { useStore } from "../store";
import { Modal } from "../ui/Modal";
import { AGENTS } from "../memory/labels";
import {
  DEFAULT_EXCLUDE_DIRS,
  type LanguageChoice,
  type ListMode,
  type ClaudeHome,
  type MemorySettings,
  type RefPathForm,
  type ThemeMode,
} from "../types";

import "./SettingsModal.css";
import { kbd } from "../lib/keys";

/** 常见编辑器的预设。value 是命令行名，Rust 侧据此决定行号参数写法。 */
const EDITORS: { value: string; label: string }[] = [
  { value: "", label: tr("System default") },
  { value: "code", label: "VS Code" },
  { value: "cursor", label: "Cursor" },
  { value: "zed", label: "Zed" },
  { value: "subl", label: "Sublime" },
  { value: "typora", label: "Typora" },
];

/** 配置目录从哪来，显示在路径下面：扫不到记忆时，用户看这一行就知道 Readout 在找哪里、为什么是那里 */
const HOME_SOURCE: Record<ClaudeHome["source"], string> = {
  custom: tr("Custom"),
  env: tr("From the CLAUDE_CONFIG_DIR environment variable"),
  default: tr("Default"),
};

const THEMES: { value: ThemeMode; label: string }[] = [
  { value: "system", label: tr("System") },
  { value: "light", label: tr("Light") },
  { value: "dark", label: tr("Dark") },
];

/** 语言名用各自的写法，不翻译：看不懂当前界面的人也得找得到自己那一项 */
const LANGUAGES: { value: LanguageChoice; label: string }[] = [
  { value: "system", label: tr("System") },
  { value: "en", label: "English" },
  // eslint-disable-next-line no-restricted-syntax -- 语言名用它自己的文字
  { value: "zh-CN", label: "简体中文" },
];

/** 切语言要重新载入窗口。先等标签、滚动位置这些去抖的写入落盘（最长 600ms，见 scrollMemo） */
const RELOAD_DELAY_MS = 700;

type PaneId = "look" | "list" | "editor" | "agent" | "scan" | "memory";

const PANES: { id: PaneId; label: string; icon: LucideIcon }[] = [
  { id: "look", label: tr("Appearance"), icon: Palette },
  { id: "list", label: tr("Document list"), icon: ListTree },
  { id: "editor", label: tr("Editor"), icon: SquarePen },
  { id: "agent", label: tr("Copy for agent"), icon: Bot },
  { id: "scan", label: tr("Scanning##pane"), icon: FolderSearch },
  { id: "memory", label: tr("Memory"), icon: Brain },
];

export function SettingsModal() {
  const open = useStore((s) => s.settingsOpen);
  const close = useStore((s) => s.closeSettings);
  const settings = useStore((s) => s.config?.settings ?? null);
  const patch = useStore((s) => s.patchSettings);
  const railPinned = useStore((s) => s.railPinned);
  const setRailPinned = useStore((s) => s.setRailPinned);
  const [error, setError] = useState<string | null>(null);
  /** 用户点了「自定义」但还没输入：预设仍是旧值，输入框要先露出来 */
  const [custom, setCustom] = useState(false);
  const [pane, setPane] = useState<PaneId>("look");
  const setClaudeDir = useStore((s) => s.setClaudeDir);
  const [home, setHome] = useState<ClaudeHome | null>(null);
  const claudeDir = settings?.memory.claudeDir;
  // 生效目录还取决于进程环境，前端算不出来，每次进记忆页、改了目录都问一次 Rust
  useEffect(() => {
    if (!open || pane !== "memory") return;
    let live = true;
    api.memoryClaudeHome().then((h) => live && setHome(h), () => {});
    return () => {
      live = false;
    };
  }, [open, pane, claudeDir]);

  if (!settings) return null;

  const apply = (p: Parameters<typeof patch>[0]) => {
    setError(null);
    patch(p).catch((e) => setError(errText(e)));
  };

  const changeLanguage = (v: LanguageChoice) => {
    if (v === settings.language) return;
    setError(null);
    patch({ language: v }).then(
      () => window.setTimeout(() => window.location.reload(), RELOAD_DELAY_MS),
      (e) => setError(errText(e)),
    );
  };

  const mem = settings.memory;
  const setMem = (p: Partial<MemorySettings>) => apply({ memory: { ...mem, ...p } });
  const toggle = (list: string[], id: string, on: boolean) =>
    on ? [...list.filter((x) => x !== id), id] : list.filter((x) => x !== id);
  const claudeOn = mem.agents.includes("claude");
  const changeClaudeDir = (pick: boolean) => {
    setError(null);
    setClaudeDir(pick).catch((e) => setError(errText(e)));
  };

  const isPreset = EDITORS.some((e) => e.value === settings.editor);
  const showCustom = custom || !isPreset;

  return (
    <Modal
      open={open}
      title={tr("Settings")}
      className="st-modal"
      footer={error ? <span className="modal-foot-error">{error}</span> : <span>{tr("Changes apply immediately")}</span>}
      onClose={close}
    >
      <div className="st-split">
        <nav className="st-nav">
          {PANES.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              className={`st-nav-item${pane === id ? " active" : ""}`}
              onClick={() => setPane(id)}
            >
              <Icon size={ICON_LG} strokeWidth={1.75} />
              {label}
            </button>
          ))}
        </nav>
        <div className="st-pane" key={pane}>
          <h2 className="st-title">{PANES.find((p) => p.id === pane)?.label}</h2>
          {pane === "look" && (
            <>
              <Row label={tr("Language")} hint={tr("Reloads the window. Your documents are not affected")}>
                <Segmented value={settings.language} options={LANGUAGES} onChange={changeLanguage} />
              </Row>
              <Row label={tr("Theme")}>
                <Segmented
                  value={settings.theme}
                  options={THEMES}
                  onChange={(v) => apply({ theme: v })}
                />
              </Row>
              <Row label={tr("Text size")} hint={`${settings.fontSize} px · ${kbd(tr("⌘= / ⌘- to adjust, ⌘0 to reset"))}`}>
                <input
                  type="range"
                  min={FONT_MIN}
                  max={FONT_MAX}
                  value={settings.fontSize}
                  onChange={(e) => apply({ fontSize: Number(e.target.value) })}
                />
              </Row>
              <Row label={tr("Content width")} hint={`${settings.contentWidth} px`}>
                <input
                  type="range"
                  min={560}
                  max={1400}
                  step={20}
                  value={settings.contentWidth}
                  onChange={(e) => apply({ contentWidth: Number(e.target.value) })}
                />
              </Row>
              {/* 原来只有切换框底栏一个图钉小图标能改，不打开切换框的人根本不知道还能常驻；
                  这里是同一个开关（uiState.railPinned），不是另存一份设置 */}
              <Row
                label={tr("Keep the project list on the left")}
                hint={kbd(tr("When off, projects live in the switcher at the top of the document list (⌘O). You can also toggle this with the pin in the switcher"))}
              >
                <input
                  type="checkbox"
                  checked={railPinned}
                  onChange={(e) => setRailPinned(e.target.checked)}
                />
              </Row>
            </>
          )}
          {pane === "list" && (
            <Row label={tr("Default view")}>
              <Segmented<ListMode>
                value={settings.defaultListMode}
                options={[
                  // 与栏 2 头部两个图标的提示同一套叫法，免得用户以为是两种视图
                  { value: "tree", label: tr("By folder") },
                  { value: "flat", label: tr("By last modified") },
                ]}
                onChange={(v) => apply({ defaultListMode: v })}
              />
            </Row>
          )}
          {pane === "editor" && (
            <>
              <p className="st-desc">{tr("The program used by “Open in editor” ({0}). The command must be in PATH or a common install location.", kbd("⌘E"))}</p>
              <Row label={tr("Editor")}>
                <Segmented
                  value={showCustom ? "__custom" : settings.editor}
                  options={[...EDITORS, { value: "__custom", label: tr("Custom") }]}
                  onChange={(v) => {
                    if (v === "__custom") {
                      setCustom(true);
                      return;
                    }
                    setCustom(false);
                    apply({ editor: v });
                  }}
                />
              </Row>
              {showCustom && (
                <Row label={tr("Custom command")} hint={tr("Command name or full path")}>
                  <DebouncedInput
                    value={isPreset ? "" : settings.editor}
                    placeholder={tr("e.g. nvim, /usr/local/bin/mate")}
                    onCommit={(v) => apply({ editor: v })}
                  />
                </Row>
              )}
            </>
          )}
          {pane === "agent" && (
            <>
              <p className="st-desc">
                {tr("“Copy reference” in the selection toolbar, {0} in the note popover and copying from the highlights panel all include the file path and line numbers, so your agent can open those lines directly.", kbd(tr("⌘Enter")))}
              </p>
              <Row
                label={tr("File path")}
                hint={
                  settings.refPath === "repo"
                    ? tr("Relative to the root of the document’s git repository. Shorter, but the agent must run inside that repository. Documents outside a repository still use the absolute path")
                    : tr("Works for agents running in any folder, including when you mount a parent folder or quote across repositories")
                }
              >
                <Segmented<RefPathForm>
                  value={settings.refPath}
                  options={[
                    { value: "absolute", label: tr("Absolute path") },
                    { value: "repo", label: tr("Relative to repository root") },
                  ]}
                  onChange={(v) => apply({ refPath: v })}
                />
              </Row>
            </>
          )}
          {pane === "scan" && (
            <>
              <Row label={tr("Respect .gitignore")} hint={tr("Off by default, because many projects ignore their generated docs/")}>
                <input
                  type="checkbox"
                  checked={settings.useGitignore}
                  onChange={(e) => apply({ useGitignore: e.target.checked })}
                />
              </Row>
              <Row label={tr("Excluded folders")} hint={tr("One folder name per line. Applies only below the mounted folder")}>
                <DebouncedTextarea
                  value={settings.excludeDirs.join("\n")}
                  onCommit={(v) => apply({ excludeDirs: v.split(/\r?\n/) })}
                />
                <button
                  className="btn st-inline"
                  onClick={() => apply({ excludeDirs: DEFAULT_EXCLUDE_DIRS })}
                >
                  {tr("Restore defaults")}
                </button>
              </Row>
            </>
          )}
          {pane === "memory" && (
            <>
              <section className="st-section">
                <h3>{tr("Sources")}</h3>
                <p className="st-desc">
                  {tr("Which agents’ per-project memory to scan. Read-only: Readout never changes any of their files.")}
                </p>
                {AGENTS.map((a) => (
                  <Row
                    key={a.id}
                    label={a.label}
                    hint={a.id === "claude" && home ? a.where.replace("~/.claude", home.dir) : a.where}
                  >
                    <label className="st-check">
                      <input
                        type="checkbox"
                        checked={mem.agents.includes(a.id)}
                        onChange={(e) => setMem({ agents: toggle(mem.agents, a.id, e.target.checked) })}
                      />
                      <span className="st-note">{a.note}</span>
                    </label>
                  </Row>
                ))}
                {claudeOn && (
                  <>
                    {home && (
                      <Row label={tr("Configuration folder")} hint={HOME_SOURCE[home.source]}>
                        <span className="st-path" title={home.dir}>
                          {home.dir}
                        </span>
                        <button className="btn" onClick={() => changeClaudeDir(true)}>
                          {tr("Change…")}
                        </button>
                        {home.source === "custom" && (
                          <button className="btn" onClick={() => changeClaudeDir(false)}>
                            {tr("Restore defaults")}
                          </button>
                        )}
                      </Row>
                    )}
                    <Row label={tr("Memory of subfolders")} hint={tr("When a parent folder is mounted, include memory from agents that ran in its subfolders")}>
                      <input type="checkbox" checked={mem.subDirs} onChange={(e) => setMem({ subDirs: e.target.checked })} />
                    </Row>
                    <Row label={tr("Worktree memory")} hint={tr("Memory under .claude/worktrees/*")}>
                      <input type="checkbox" checked={mem.worktrees} onChange={(e) => setMem({ worktrees: e.target.checked })} />
                    </Row>
                    <Row label={tr("List MEMORY.md")} hint={tr("Show the index file itself at the top of the memory list")}>
                      <input type="checkbox" checked={mem.showIndex} onChange={(e) => setMem({ showIndex: e.target.checked })} />
                    </Row>
                  </>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="st-row">
      <div className="st-label">
        {label}
        {hint && <div className="st-hint">{hint}</div>}
      </div>
      <div className="st-control">{children}</div>
    </div>
  );
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="st-seg">
      {options.map((o) => (
        <button
          key={o.value}
          className={o.value === value ? "active" : ""}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** 失焦或 Enter 时提交，避免每敲一个字就落一次盘。Esc 放弃并还原。 */
function DebouncedInput({
  value,
  placeholder,
  onCommit,
}: {
  value: string;
  placeholder?: string;
  onCommit: (v: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft.trim() !== value) onCommit(draft.trim());
  };
  return (
    <input
      className="st-input"
      value={draft}
      placeholder={placeholder}
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") {
          // 只还原本框，别把整个弹框关掉
          e.stopPropagation();
          setDraft(value);
        }
      }}
    />
  );
}

function DebouncedTextarea({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <textarea
      className="st-textarea"
      value={draft}
      spellCheck={false}
      rows={6}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== value) onCommit(draft);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          setDraft(value);
        }
      }}
    />
  );
}
