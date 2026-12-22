/**
 * 一个空间的详情：上半编辑空间本身（名称），下半管理它的工程。
 * 删除空间不在这里 —— 它在弹框标题栏，连同确认态一起由 SpaceManager 组装。
 *
 * 名称是「失焦即提交」的内联输入，不做保存按钮：
 * 这一页没有别的可提交的东西，一个孤零零的保存按钮只会让人犹豫改没改上。
 *
 * 「拆分挂载」与「添加工程」并排在工程标题行右侧：两者都是往这个空间里加工程，
 * 只是一个整目录挂、一个拆成几个挂，放在一起才看得出是同一件事的两种做法。
 *
 * 工程排序不在这里而在工程列表（栏 1 或切换框右栏）：分组标题只在那份列表里出现，在这里拖看不见自己落进了哪一组。
 */
import { tr } from "../i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { FolderPlus, Layers } from "lucide-react";
import { ICON_MD } from "../ui/iconSize";

import { errText } from "../api";
import { projectsOf, useStore } from "../store";
import type { Space } from "../types";
import { ProjectRow } from "./ProjectRow";

interface Props {
  space: Space;
  busy: boolean;
  onError: (msg: string | null) => void;
  onAddProject: () => void;
  onAddSplit: () => void;
}

export function SpaceDetail({ space, busy, onError, onAddProject, onAddSplit }: Props) {
  const config = useStore((s) => s.config);
  // 过滤出的数组每次都是新引用，写进 selector 会让 zustand 认为状态一直在变
  const projects = useMemo(() => projectsOf(config, space.id), [config, space.id]);
  const updateSpace = useStore((s) => s.updateSpace);

  const [name, setName] = useState(space.name);
  /** Esc 放弃编辑后紧跟的那次 blur 不提交。 */
  const dropped = useRef(false);

  // 名称可能被后端去重改写（「研究」→「研究 2」），以服务端结果为准
  useEffect(() => setName(space.name), [space.name]);

  async function commit(patch: { name?: string }) {
    try {
      await updateSpace(space.id, patch);
      onError(null);
    } catch (e) {
      onError(errText(e));
      setName(space.name);
    }
  }

  return (
    <>
      <section className="sedit">
        <label className="sedit-row">
          <span className="sedit-label">{tr("Name")}</span>
          <input
            className="sedit-input"
            value={name}
            spellCheck={false}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => {
              // Esc 里的 setName 要到下一轮渲染才生效，紧跟着的 blur 看到的还是改过的名字，
              // 不拦一下「放弃」就成了「保存」
              if (dropped.current) {
                dropped.current = false;
                return;
              }
              if (name.trim() !== space.name) void commit({ name });
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              // 弹框监听着 Esc，输入框里按 Esc 应该只是放弃这次编辑
              if (e.key === "Escape") {
                e.stopPropagation();
                dropped.current = true;
                setName(space.name);
                e.currentTarget.blur();
              }
            }}
          />
        </label>
      </section>

      <div className="sp-section-head">
        <span className="sp-section-title">{tr("Projects")}</span>
        {projects.length > 0 && <span className="sp-count">{projects.length}</span>}
        <div className="sp-section-actions">
          <button
            className="btn"
            onClick={onAddSplit}
            disabled={busy}
            title={tr("Scan a folder and split the subfolders worth mounting into separate projects")}
          >
            <Layers size={ICON_MD} />
            {tr("Split mount")}
          </button>
          <button className="btn btn-primary" onClick={onAddProject} disabled={busy}>
            <FolderPlus size={ICON_MD} />
            {tr("Add project")}
          </button>
        </div>
      </div>

      {projects.length === 0 ? (
        <div className="sp-empty-projects">
          {/* 空状态插图，不是按钮图标，不取 iconSize 三档 */}
          <FolderPlus size={22} strokeWidth={1.5} />
          <div>{tr("This space has no projects yet")}</div>
          <div style={{ fontSize: "var(--modal-fs-meta)" }}>
            {tr("Click “Add project” above and choose any folder that contains Markdown")}
            <br />
            {tr("Folders are scanned recursively. Hidden folders, node_modules, dist and the like are skipped")}
          </div>
        </div>
      ) : (
        <ul className="sp-list">
          {projects.map((p) => (
            <ProjectRow key={p.id} project={p} />
          ))}
        </ul>
      )}
    </>
  );
}
