/**
 * 一个空间的工程列表：钉住的栏 1 与工程切换器浮层共用这一份实现。
 *
 * 两处放的是同一份列表、同一套整理动作（颜色、上方分组、重命名、移除、拖动排序），
 * 只是容器不同。分开写两份迟早会有一边少了某个动作，或者分组的画法不一样。
 *
 * 右键菜单只放几个顺手的动作：看着列表想整理一下时，不必为了一个颜色专门开一次空间管理。
 * 排序也只在这里拖：分组标题只在这份列表里出现，拖的时候要看得见自己落进了哪一组。
 *
 * `flat`：切换器里输入了过滤词时的形态 —— 结果按匹配程度排，原来的顺序与分组已经不成立，
 * 所以不画分组、不能拖，右键菜单里也不给分组动作（「上方」指的是哪一个已经说不清）。
 */
import { tr } from "../i18n";
import {
  type CSSProperties,
  Fragment,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AlertTriangle, Layers } from "lucide-react";
import { ICON_MD } from "../ui/iconSize";

import { errText } from "../api";
import { useStore } from "../store";
import type { Project, ProjectOrder, SpaceColor } from "../types";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";
import { moveItem, SortableItem, SortableList } from "../ui/Sortable";

import "./ProjectList.css";

/** 列表的一项：工程本身，或它上方的分组标题 / 分割线 */
interface Entry {
  key: string;
  project: Project;
  /** 工程在本空间里的下标 */
  index: number;
  header: boolean;
}

/**
 * 拖完之后按新的排列重新分配分组标记：标题停在原位，落到它下面紧挨着的那个工程上。
 * 若一个标题下面紧跟着另一个标题（这一组被拖空了），前一个随空组一起消失。
 */
function regroup(order: Entry[]): ProjectOrder[] {
  const out: ProjectOrder[] = [];
  let mark: Project | null = null;
  for (const e of order) {
    if (e.header) {
      mark = e.project;
      continue;
    }
    out.push({ id: e.project.id, divider: !!mark, label: mark?.dividerLabel ?? null });
    mark = null;
  }
  return out;
}

/**
 * 「添加工程」及它没挂上的原因。原因就地显示在列表下面而不是转去空间弹框：
 * 弹框的错误条是它自己的局部状态，从这里带不过去，转过去用户只会看到一个空的空间详情。
 */
export function useQuickAdd(spaceId: string | null) {
  const pickAndAdd = useStore((s) => s.pickAndAdd);
  const [error, setError] = useState<string | null>(null);
  // 说明属于发起挂载的那个空间，切走了就不该还挂在别的空间的列表下面
  useEffect(() => setError(null), [spaceId]);

  const add = useCallback(async () => {
    if (!spaceId) return;
    setError(null);
    try {
      await pickAndAdd(spaceId);
    } catch (e) {
      setError(errText(e));
    }
  }, [spaceId, pickAndAdd]);

  return { add, error, clearError: () => setError(null) };
}

/** 工程行的首列：颜色点，目录失效时换成警示 */
function ProjectIcon({ project: p, broken }: { project: Project; broken: boolean }) {
  if (broken) return <AlertTriangle size={ICON_MD} className="rail-icon" />;
  // 每项都是目录，文件夹图形不带信息；颜色才是，一个点就够（与访达标签同源）。
  // 没设颜色画空心圈而不是留空，否则这一行的名字看着像缩进了
  return (
    <span
      className={`rail-dot${p.color ? "" : " none"}`}
      style={p.color ? ({ "--dot": `var(--sc-${p.color})` } as CSSProperties) : undefined}
    />
  );
}

/** 一行工程按钮。切换器的「最近」也用它，与下面的完整列表长得一样 */
export function ProjectRow({
  project: p,
  active,
  hi,
  menuOpen,
  hideTitle,
  onClick,
  onContextMenu,
  onMouseMove,
}: {
  project: Project;
  active: boolean;
  hi?: boolean;
  menuOpen?: boolean;
  /** 拖动中不显示悬停提示，免得它跟着指针盖住别的工程 */
  hideTitle?: boolean;
  onClick: () => void;
  onContextMenu?: (e: ReactMouseEvent) => void;
  onMouseMove?: (e: ReactMouseEvent) => void;
}) {
  const broken = useStore((s) => s.brokenIds.has(p.id));
  const cls = `rail-item${active ? " active" : ""}${broken ? " broken" : ""}${
    hi ? " hi" : ""
  }${menuOpen ? " menu-open" : ""}`;
  return (
    <button
      className={cls}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onMouseMove={onMouseMove}
      title={hideTitle ? undefined : broken ? tr("Source folder is missing: {0}", p.path) : p.path}
      aria-current={active || undefined}
    >
      <ProjectIcon project={p} broken={broken} />
      <span className="rail-name">{p.name}</span>
    </button>
  );
}

/** 「全部工程」：栏 2 按修改时间合看本空间所有工程的文档 */
export function AllProjectsRow({
  count,
  active,
  hi,
  onClick,
  onMouseMove,
}: {
  count: number;
  active: boolean;
  hi?: boolean;
  onClick: () => void;
  onMouseMove?: (e: ReactMouseEvent) => void;
}) {
  return (
    <button
      className={`rail-item rail-all${active ? " active" : ""}${hi ? " hi" : ""}`}
      onClick={onClick}
      onMouseMove={onMouseMove}
      title={tr("Documents from every project in this space, newest first")}
      aria-current={active || undefined}
    >
      <Layers size={ICON_MD} className="rail-icon" />
      <span className="rail-name">{tr("All projects")}</span>
      <span className="rail-count">{count}</span>
    </button>
  );
}

export function ProjectList({
  spaceId,
  projects,
  flat = false,
  activeId,
  hiId,
  onHover,
  onPick,
}: {
  spaceId: string | null;
  /** 不 flat 时是本空间的全部工程（按空间里的顺序）；flat 时是过滤后的结果 */
  projects: Project[];
  flat?: boolean;
  /** 当前工程；停在「全部工程」时传 null */
  activeId: string | null;
  /** 切换器里键盘 / 指针停着的那一项 */
  hiId?: string | null;
  onHover?: (e: ReactMouseEvent, id: string) => void;
  onPick: (id: string) => void;
}) {
  const setProjectColor = useStore((s) => s.setProjectColor);
  const setProjectDivider = useStore((s) => s.setProjectDivider);
  const removeProject = useStore((s) => s.removeProject);
  const arrangeProjects = useStore((s) => s.arrangeProjects);
  const notify = useStore((s) => s.notify);

  // 工程的右键菜单。与标签栏一致：右键不切换工程，只对它弹菜单。
  // group：菜单是从分组标题 / 分割线上弹出的，只列分组相关的动作
  const [ctx, setCtx] = useState<{ id: string; x: number; y: number; group?: boolean } | null>(
    null,
  );
  const closeCtx = useCallback(() => setCtx(null), []);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  // 正在编辑哪个工程上方的分组名。isNew：分组还没落盘，放弃编辑就什么都不留
  const [groupEdit, setGroupEdit] = useState<{ id: string; isNew: boolean } | null>(null);
  // 菜单开着时工程被别处移除了，菜单跟着消失
  const ctxIdx = ctx ? projects.findIndex((p) => p.id === ctx.id) : -1;
  const target = ctxIdx >= 0 ? projects[ctxIdx] : null;
  // 菜单上的动作失败时行内没有地方放原因（栏 1 最窄 160px），交给全局提示条
  const run = (job: Promise<void>) => void job.catch((e) => notify(errText(e)));

  // 分组标题也是列表里的一项：不能拖，但能被放 —— 拖到标题上方就落进上一组，拖到下方就落进这一组，
  // 否则组与组的交界处只能放进其中一边
  const entries = useMemo(
    () =>
      projects.flatMap((p, index): Entry[] => {
        const row = { key: p.id, project: p, index, header: false };
        if (flat) return [row];
        // 第一个工程上方的无名分组不画线，也就不占一项
        const shown = (p.divider && p.dividerLabel) || (p.divider && index > 0);
        return shown ? [{ ...row, key: `g:${p.id}`, header: true }, row] : [row];
      }),
    [projects, flat],
  );
  const entryKeys = useMemo(() => entries.map((x) => x.key), [entries]);
  const [dragId, setDragId] = useState<string | null>(null);

  // 分组标题与分割线：双击改名、右键弹分组菜单
  const groupHandlers = (id: string) => ({
    onDoubleClick: () => setGroupEdit({ id, isNew: false }),
    onContextMenu: (e: ReactMouseEvent) => {
      e.preventDefault();
      setCtx({ id, x: e.clientX, y: e.clientY, group: true });
    },
  });

  const targetLabel = target?.divider ? target.dividerLabel : null;
  const above = ctx?.group ? "" : tr(" above");
  const groupItems: MenuItem[] =
    !target || flat
      ? []
      : targetLabel || (target.divider && ctxIdx > 0)
        ? [
            {
              label: targetLabel ? tr("Rename group{0}", above) : tr("Name the divider{0}", above),
              onSelect: () => setGroupEdit({ id: target.id, isNew: false }),
            },
            {
              label: tr("Remove group{0}", above),
              // 只有起过名的才要确认：丢的是用户打过的字，一条线随手就能加回来
              ...(targetLabel ? { danger: true, confirm: tr("Click again to remove the group") } : {}),
              onSelect: () => run(setProjectDivider(target.id, false)),
            },
          ]
        : [{ label: tr("Add group above"), onSelect: () => setGroupEdit({ id: target.id, isNew: true }) }];

  const rows = (
    <div className="rail-projects">
      {entries.map(({ key, project: p, index: i, header }) => {
        const label = p.divider ? p.dividerLabel : null;
        const groupCls = `rail-group${i === 0 ? " first" : ""}`;
        const editingGroup = groupEdit?.id === p.id;
        const groupInput = (
          <div className={groupCls}>
            <GroupRename
              project={p}
              first={i === 0}
              isNew={!!groupEdit?.isNew}
              onDone={() => setGroupEdit(null)}
            />
          </div>
        );

        if (header) {
          return (
            <SortableItem key={key} id={key} fixed className="rail-drag">
              {/* 有名字的分组只显示文字（第一组也显示）；
                  无名分组画线，第一个工程上方不画（entries 里已排除） */}
              {editingGroup ? (
                groupInput
              ) : label ? (
                <div
                  className={groupCls}
                  role="heading"
                  aria-level={3}
                  title={label}
                  {...groupHandlers(p.id)}
                >
                  {label}
                </div>
              ) : (
                <div className="rail-sep" role="separator" {...groupHandlers(p.id)} />
              )}
            </SortableItem>
          );
        }

        const renaming = renamingId === p.id;
        // 还没有标题项的工程正在新建分组：输入框临时插在它上方，不参与排序
        const newGroup = editingGroup && !entries.some((x) => x.key === `g:${p.id}`);
        const row = renaming ? (
          // 输入框不能放在 button 里，改名期间这一行换成 div
          <RenamingRow project={p} onDone={() => setRenamingId(null)} />
        ) : (
          <ProjectRow
            project={p}
            active={p.id === activeId}
            hi={p.id === hiId}
            menuOpen={p.id === ctx?.id}
            hideTitle={!!dragId}
            onClick={() => onPick(p.id)}
            onMouseMove={onHover ? (e) => onHover(e, p.id) : undefined}
            onContextMenu={(e) => {
              e.preventDefault();
              setCtx({ id: p.id, x: e.clientX, y: e.clientY });
            }}
          />
        );
        return (
          <Fragment key={key}>
            {newGroup && groupInput}
            {flat ? (
              row
            ) : (
              <SortableItem id={key} fixed={renaming} className="rail-drag">
                {row}
              </SortableItem>
            )}
          </Fragment>
        );
      })}
    </div>
  );

  return (
    <>
      {flat ? (
        rows
      ) : (
        <SortableList
          ids={entryKeys}
          axis="y"
          onActiveChange={setDragId}
          onMove={(_a, _o, from, to) => {
            if (spaceId) run(arrangeProjects(spaceId, regroup(moveItem(entries, from, to))));
          }}
        >
          {rows}
        </SortableList>
      )}

      {ctx && target && (
        <ContextMenu
          x={ctx.x}
          y={ctx.y}
          onClose={closeCtx}
          items={
            ctx.group
              ? groupItems
              : [
                  {
                    palette: target.color,
                    onPick: (c: SpaceColor | "") => run(setProjectColor(target.id, c)),
                  },
                  "sep",
                  ...groupItems,
                  { label: tr("Rename"), onSelect: () => setRenamingId(target.id) },
                  "sep",
                  {
                    label: tr("Remove project"),
                    danger: true,
                    confirm: tr("Click again to remove"),
                    onSelect: () => run(removeProject(target.id)),
                  },
                ]
          }
        />
      )}
    </>
  );
}

/** 改名中的那一行：图标位不变，名字换成输入框，进出编辑态时名字的位置不跳 */
function RenamingRow({ project, onDone }: { project: Project; onDone: () => void }) {
  const broken = useStore((s) => s.brokenIds.has(project.id));
  return (
    <div className={`rail-item${broken ? " broken" : ""}`}>
      <ProjectIcon project={project} broken={broken} />
      <RailRename project={project} onDone={onDone} />
    </div>
  );
}

/**
 * 就地改名：回车与失焦都算提交，Esc 放弃，与空间管理页那一行的行为一致。
 * 不等 IPC 回来就收起输入框 —— 改名只会因为工程已不存在而失败，那时这一行本身也该消失了。
 */
function RailRename({ project, onDone }: { project: Project; onDone: () => void }) {
  const renameProject = useStore((s) => s.renameProject);
  const notify = useStore((s) => s.notify);
  const [draft, setDraft] = useState(project.name);
  const ref = useRef<HTMLInputElement>(null);
  // 回车或 Esc 之后输入框卸载，还会再来一次 blur；只认第一次的结论
  const settled = useRef(false);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  function finish(commit: boolean) {
    if (settled.current) return;
    settled.current = true;
    onDone();
    const next = draft.trim();
    if (commit && next && next !== project.name) {
      renameProject(project.id, next).catch((e) => notify(errText(e)));
    }
  }

  return (
    <input
      ref={ref}
      className="rail-rename"
      value={draft}
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        // 回车与 Esc 都只属于这个输入框：切换器浮层不该再拿回车去打开高亮的工程，
        // Esc 也别顺带把浮层或查找条关了
        if (e.key === "Enter") {
          e.stopPropagation();
          finish(true);
        }
        if (e.key === "Escape") {
          e.stopPropagation();
          finish(false);
        }
      }}
    />
  );
}

/**
 * 分组名的就地输入，交互同 RailRename。留空确认 = 无名分组，画成细线；
 * 但第一个工程上方不画线，那里留空就等于没有分组。
 */
function GroupRename({
  project,
  first,
  isNew,
  onDone,
}: {
  project: Project;
  first: boolean;
  isNew: boolean;
  onDone: () => void;
}) {
  const setProjectDivider = useStore((s) => s.setProjectDivider);
  const notify = useStore((s) => s.notify);
  const [draft, setDraft] = useState(project.dividerLabel ?? "");
  const ref = useRef<HTMLInputElement>(null);
  const settled = useRef(false);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  function finish(commit: boolean) {
    if (settled.current) return;
    settled.current = true;
    onDone();
    if (!commit) return;
    const label = draft.trim() || null;
    const fail = (e: unknown) => notify(errText(e));
    if (!label && first) {
      // 第一组留空 = 不分组
      if (project.divider) setProjectDivider(project.id, false).catch(fail);
      return;
    }
    // 已有分组原样确认就不发 IPC
    if (!isNew && project.divider && label === project.dividerLabel) return;
    setProjectDivider(project.id, true, label).catch(fail);
  }

  return (
    <input
      ref={ref}
      className="rail-rename rail-group-input"
      value={draft}
      spellCheck={false}
      placeholder={first ? tr("Group name") : tr("Group name, or leave empty for a plain divider")}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.stopPropagation();
          finish(true);
        }
        if (e.key === "Escape") {
          e.stopPropagation();
          finish(false);
        }
      }}
    />
  );
}
