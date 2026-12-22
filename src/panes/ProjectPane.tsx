/**
 * 钉住的栏 1：当前空间 + 它的工程列表。
 *
 * 默认不钉：切工程是低频动作，平时由栏 2 顶部的切换器（ProjectSwitcher，⌘O）承担；
 * 频繁跨工程的人钉住之后才回到这一列。列表本身与切换弹框共用 ProjectList，
 * 两处的分组、颜色、右键菜单、拖动排序是同一份实现。
 *
 * 顶部是当前空间而不是又一列侧轨：一次只面对一个空间的工程，
 * 栏 1 的长度就只跟这个空间的规模有关，不会被别的空间撑长。点它打开的是 ⌘O 那个双栏弹框。
 * 成批的增删改在空间管理弹框里；这里只管「添加工程」与列表上的顺手整理。
 */
import { tr } from "../i18n";
import { useMemo } from "react";
import { ChevronDown, Plus } from "lucide-react";
import { ICON_MD } from "../ui/iconSize";

import { projectsOf, spacesOf, useStore } from "../store";
import { BrandGlyph } from "../ui/BrandGlyph";
import { SpaceMark } from "../ui/SpaceMark";
import { AllProjectsRow, ProjectList, useQuickAdd } from "./ProjectList";

import "./ProjectPane.css";
import { kbd } from "../lib/keys";

export function ProjectPane() {
  const config = useStore((s) => s.config);
  const spaceId = useStore((s) => s.currentSpaceId);
  const spaces = spacesOf(config);
  const space = spaces.find((x) => x.id === spaceId) ?? null;
  // 过滤出的数组每次都是新引用，直接写进 selector 会让 zustand 认为状态一直在变
  const projects = useMemo(() => projectsOf(config, spaceId), [config, spaceId]);
  const currentId = useStore((s) => s.currentProjectId);
  const spaceAll = useStore((s) => s.spaceAll);
  const selectProject = useStore((s) => s.selectProject);
  const setSpaceAll = useStore((s) => s.setSpaceAll);
  const switcherOpen = useStore((s) => s.switcherOpen);
  const setSwitcherOpen = useStore((s) => s.setSwitcherOpen);
  const { add: quickAdd, error: addError, clearError } = useQuickAdd(spaceId);

  return (
    <div className="pane rail">
      {/* 切换器钉在栏 1 顶部：它是下面这份工程列表的标题，先说在哪个空间、再列工程，
          所以给足身份：标识块 + 名字 + 工程数。品牌不和它争顶部，降到底部签名行 */}
      <div className="rail-head">
        {/* 切空间与切工程只有一个地方：⌘O 那个双栏弹框。钉住时这里点开的也是它，
            不另做一套空间下拉 —— 两种布局各一套切换方式，换了布局就得重新学 */}
        <button
          className={`rail-switch${switcherOpen ? " open" : ""}`}
          onClick={() => setSwitcherOpen(!switcherOpen)}
          title={`${space ? tr("{0} · {1} {1|project|projects}\n", space.name, projects.length) : ""}${kbd(tr("Switch space (⌘O)"))}`}
          aria-haspopup="dialog"
          aria-expanded={switcherOpen}
        >
          <SpaceMark space={space} size={22} />
          <span className="rail-switch-text">
            <span className={`rail-space-name${space ? "" : " empty"}`}>
              {space?.name ?? tr("Select a space")}
            </span>
            <span className="rail-space-sub">{tr("{0} {0|project|projects}", projects.length)}</span>
          </span>
          <ChevronDown size={ICON_MD} className="rail-switch-icon" />
        </button>
        {/* 这里不放「取消钉住」：出口在切换框底栏的钉住按钮与 设置 › 外观 */}
      </div>

      <div className="rail-scroll">
        {projects.length === 0 ? (
          // 空的时候这里是唯一的添加入口，底部的 + 收起，免得两个按钮挨着做同一件事
          <div className="rail-empty">
            {tr("Choose a folder that contains Markdown to start reading")}
            <button className="rail-empty-add" onClick={quickAdd}>
              {tr("Add project")}
            </button>
          </div>
        ) : (
          <>
            {/* 只有一个工程时「全部」就是它自己，多一项只是噪音 */}
            {projects.length > 1 && (
              <div className="rail-all-wrap">
                <AllProjectsRow
                  count={projects.length}
                  active={spaceAll}
                  onClick={() => setSpaceAll(true)}
                />
              </div>
            )}
            <ProjectList
              spaceId={spaceId}
              projects={projects}
              activeId={spaceAll ? null : currentId}
              onPick={selectProject}
            />
          </>
        )}

        {/* 放在列表之后而不是空状态里：一批里挂上了一部分时空状态就没了，剩下的原因仍要看得到 */}
        {addError && (
          <button className="rail-error" onClick={clearError} title={tr("Click to dismiss")}>
            {addError}
          </button>
        )}
      </div>

      {/* 底部签名行：高度沿用全宽底栏的 --statusbar-h；有工程时右侧放常驻的添加工程 */}
      <div className="rail-foot">
        <BrandGlyph size={12} />
        <span className="rail-foot-name">{"Readout"}</span>
        {projects.length > 0 && (
          <button
            className="rail-foot-add"
            onClick={quickAdd}
            title={tr("Add project")}
            aria-label={tr("Add project")}
          >
            <Plus size={ICON_MD} />
          </button>
        )}
      </div>
    </div>
  );
}
