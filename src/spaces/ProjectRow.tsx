/**
 * 空间管理弹框里的一行工程：内联重命名 + 设置颜色 + 移除 + 失效后重新定位。
 * 排序在工程列表（栏 1 或切换框右栏）里拖动，这里只按那个顺序列出。
 *
 * 所有确认/输入都做成内联的，不用原生 confirm/prompt ——
 * 原生对话框会阻塞整个 webview，且样式与应用格格不入。
 */
import { tr } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { AlertTriangle, MapPin, Pencil, Trash2 } from "lucide-react";
import { ICON_MD } from "../ui/iconSize";

import { errText } from "../api";
import { useStore } from "../store";
import { SPACE_COLORS, type Project, type SpaceColor } from "../types";

export function ProjectRow({ project }: { project: Project }) {
  const removeProject = useStore((s) => s.removeProject);
  const renameProject = useStore((s) => s.renameProject);
  const relocateProject = useStore((s) => s.relocateProject);
  const setProjectColor = useStore((s) => s.setProjectColor);
  const broken = useStore((s) => s.brokenIds.has(project.id));

  const [mode, setMode] = useState<"idle" | "confirm-remove" | "rename">("idle");
  const [draft, setDraft] = useState(project.name);
  const [error, setError] = useState<string | null>(null);
  const [colorOpen, setColorOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const colorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (mode === "rename") {
      setDraft(project.name);
      // 等 input 真正挂上再选中，否则 select() 落空
      requestAnimationFrame(() => inputRef.current?.select());
    }
  }, [mode, project.name]);

  // 点外面收起颜色弹层
  useEffect(() => {
    if (!colorOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!colorRef.current?.contains(e.target as Node)) setColorOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [colorOpen]);

  async function commitRename() {
    const next = draft.trim();
    if (!next || next === project.name) {
      setMode("idle");
      return;
    }
    try {
      await renameProject(project.id, next);
      setMode("idle");
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }

  async function commitColor(c: SpaceColor | "") {
    try {
      await setProjectColor(project.id, c);
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }

  async function relocate() {
    const picked = await open({
      directory: true,
      multiple: false,
      title: tr("Choose a new folder for “{0}”", project.name),
    });
    if (typeof picked !== "string") return;
    try {
      await relocateProject(project.id, picked);
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }

  return (
    <li className={`prow${broken ? " broken" : ""}`}>
      <div className="prow-main">
        {mode === "rename" ? (
          <input
            ref={inputRef}
            className="prow-input"
            value={draft}
            spellCheck={false}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => void commitRename()}
            onKeyDown={(e) => {
              if (e.key === "Enter") void commitRename();
              // 弹框也监听 Esc，这里要拦住，否则放弃改名会连带把弹框关了
              if (e.key === "Escape") {
                e.stopPropagation();
                setMode("idle");
              }
            }}
          />
        ) : (
          <div className="prow-name">
            {broken && <AlertTriangle size={ICON_MD} />}
            {project.name}
          </div>
        )}
        <div className="prow-path" title={project.path}>
          {broken ? tr("Source folder is missing · ") : ""}
          {project.path}
        </div>
        {error && <div className="prow-error">{error}</div>}
      </div>

      <div className="prow-actions">
        {mode === "confirm-remove" ? (
          <>
            <span className="prow-ask">{tr("Remove?")}</span>
            <button
              className="btn btn-danger"
              onClick={async () => {
                try {
                  await removeProject(project.id);
                } catch (e) {
                  setError(errText(e));
                  setMode("idle");
                }
              }}
            >
              {tr("Confirm##inline")}
            </button>
            <button className="btn" onClick={() => setMode("idle")}>
              {tr("Cancel")}
            </button>
          </>
        ) : mode === "rename" ? null : (
          <>
            <div className="prow-color" ref={colorRef}>
              <button
                className="prow-color-dot"
                data-color={project.color || ""}
                title={tr("Set color")}
                onClick={() => setColorOpen((v) => !v)}
              />
              {colorOpen && (
                <div className="prow-color-pop">
                  {SPACE_COLORS.map((c) => (
                    <button
                      key={c}
                      className={`swatch${project.color === c ? " active" : ""}`}
                      data-color={c}
                      title={c}
                      onClick={() => {
                        void commitColor(c);
                        setColorOpen(false);
                      }}
                    />
                  ))}
                  {project.color && (
                    <button
                      className="prow-color-clear"
                      title={tr("Clear color")}
                      onClick={() => {
                        void commitColor("");
                        setColorOpen(false);
                      }}
                    >
                      {tr("Clear")}
                    </button>
                  )}
                </div>
              )}
            </div>
            {broken && (
              <button className="btn" onClick={relocate} title={tr("Choose another folder")}>
                <MapPin size={ICON_MD} />
              </button>
            )}
            <button className="btn" onClick={() => setMode("rename")} title={tr("Rename")}>
              <Pencil size={ICON_MD} />
            </button>
            <button className="btn" onClick={() => setMode("confirm-remove")} title={tr("Remove project")}>
              <Trash2 size={ICON_MD} />
            </button>
          </>
        )}
      </div>
    </li>
  );
}