/**
 * 工程切换器：工程列表不钉成栏 1 时，换工程走这里。
 *
 * - `ProjectSwitcher`：栏 2 最顶上的面包屑「空间 › 工程 ▾」。它同时回答「我现在在读哪个工程」——
 *   栏 1 不常驻之后，这件事总得有个地方说，放在文档列表头上，正好是这份清单的标题。
 * - `ProjectSwitcherPopover`：⌘O / 点面包屑 / 钉住时点栏 1 顶部弹出的双栏弹框，
 *   由 store 的 `switcherOpen` 控制。切空间与切工程只有这一个地方，钉不钉住都一样。
 *   外壳是 `ui/Modal` 的 `ModalFrame`：开本、位置、字号与空间管理等弹框是同一套，只是头部换成搜索框。
 *
 * 为什么是双栏而不是「工程浮层里再套一个空间下拉」：两层叠着的菜单要先开一层再开一层，
 * 选了空间还会被直接扔进它的某个工程。现在左栏是空间、右栏是左栏那个空间的工程，
 * 点左栏只是换右栏的内容，右栏选了工程才真正切换（空间跟着换）。
 * 搜索框跨所有空间：记得工程名、不记得它在哪个空间是常态。
 * 不贴着面包屑往下长而是居中：双栏要的宽度栏 2 给不出来，而且钉住 / 侧栏收起时本来也没有可贴的东西。
 * 也不另定一个「偏上」的位置：它和空间管理常常前后脚打开（左栏底部「管理空间…」），
 * 两个框一大一小、一高一低地换着出现，像是两个应用。
 *
 * 右栏的列表与钉住的栏 1 是同一个 ProjectList：分组、颜色、右键菜单、拖动排序都在，
 * 不钉住的人也不会因此失去整理工程的地方。
 *
 * 键盘：↑↓ 在右栏可见项之间走、←→ 换左栏的空间、回车打开、Esc 收起。
 * 一打开默认停在「最近」的第一项（上一个工程），⌘O 回车就是在两个工程之间来回。
 *
 * 焦点：打开时在搜索框里，指针一进列表区就挪到弹框本身（`releaseInput`）。
 * 原因是 macOS 上第三方中文输入法（实测微信输入法）在 WKWebView 里有文本框聚焦时会吃掉第一次鼠标按下，
 * 表现为「点工程第一下没反应、第二下才切」。Playwright 的 WebKit 没有输入法这一层，复现不出来。
 * 焦点挪走后键盘照常（按键由弹框自己接），直接打字会把焦点送回搜索框。
 */
import { tr } from "../i18n";
import {
  Fragment,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChevronDown, ChevronRight, Pin, PinOff, Plus, Search, Settings2 } from "lucide-react";
import { ICON_LG, ICON_MD } from "../ui/iconSize";

import { errText } from "../api";
import { projectsOf, spacesOf, useStore } from "../store";
import type { Project } from "../types";
import { ModalFrame } from "../ui/Modal";
import { SpaceMark } from "../ui/SpaceMark";
import { AllProjectsRow, ProjectList, ProjectRow, useQuickAdd } from "./ProjectList";

import "./ProjectSwitcher.css";
import { kbd } from "../lib/keys";

/** 「最近」最多几项。再多就和下面的完整列表重复了 */
const RECENT_MAX = 3;
/**
 * 工程少于这个数不显示「最近」：一屏就能看完的列表，再置顶几项只是把同样的名字列两遍。
 */
const RECENT_MIN_PROJECTS = 6;

/**
 * 工程名的模糊匹配，大小写不敏感。返回分数（越小越靠前），不匹配返回 null。
 * 连续子串优先（开头命中最好），其次按字符顺序的子序列（`rdo` 能找到 readout），
 * 子序列按首末跨度排 —— 字挨得越近越像用户要的那个。
 */
function fuzzyScore(name: string, q: string): number | null {
  const n = name.toLowerCase();
  const at = n.indexOf(q);
  if (at >= 0) return at;
  let from = 0;
  let first = -1;
  for (const ch of q) {
    const i = n.indexOf(ch, from);
    if (i < 0) return null;
    if (first < 0) first = i;
    from = i + ch.length;
  }
  return 1000 + (from - first);
}

/** 面包屑：栏 2 顶部一整条按钮 */
export function ProjectSwitcher() {
  const config = useStore((s) => s.config);
  const spaceId = useStore((s) => s.currentSpaceId);
  const currentId = useStore((s) => s.currentProjectId);
  const spaceAll = useStore((s) => s.spaceAll);
  const open = useStore((s) => s.switcherOpen);
  const setSwitcherOpen = useStore((s) => s.setSwitcherOpen);
  const pickAndAdd = useStore((s) => s.pickAndAdd);
  const notify = useStore((s) => s.notify);
  const space = spacesOf(config).find((x) => x.id === spaceId) ?? null;
  const projects = useMemo(() => projectsOf(config, spaceId), [config, spaceId]);
  const project = projects.find((p) => p.id === currentId) ?? null;

  const spacePart = (
    <>
      <SpaceMark space={space} size={18} />
      <span className="psw-crumb-space">{space?.name ?? tr("Select a space")}</span>
      {/* 面包屑的分隔与下拉箭头跟着两侧文字的字号走，不是按钮，不取 iconSize 三档 */}
      <ChevronRight size={12} className="psw-crumb-sep" />
    </>
  );

  if (projects.length === 0) {
    // 空空间：面包屑本身就是引导，「添加工程」直接可点，不必先打开浮层再找。
    // 这里没有地方放没挂上的原因，交给全局提示条
    return (
      <div className="psw-bar">
        <button
          className={`psw-crumb psw-crumb-head${open ? " open" : ""}`}
          onClick={() => setSwitcherOpen(!open)}
          title={kbd(tr("Switch space (⌘O)"))}
        >
          {spacePart}
        </button>
        <button
          className="psw-crumb-add"
          onClick={() => {
            if (spaceId) pickAndAdd(spaceId).catch((e) => notify(errText(e)));
          }}
        >
          <Plus size={ICON_MD} />
          {tr("Add project")}
        </button>
      </div>
    );
  }

  return (
    <div className="psw-bar">
      <button
        className={`psw-crumb${open ? " open" : ""}`}
        onClick={() => setSwitcherOpen(!open)}
        title={`${project && !spaceAll ? project.path : tr("Switch project")}\n${kbd(tr("Switch project (⌘O)"))}`}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        {spacePart}
        <span className={`psw-crumb-proj${project || spaceAll ? "" : " empty"}`}>
          {spaceAll ? tr("All projects") : (project?.name ?? tr("Select a project"))}
        </span>
        <ChevronDown size={13} className="psw-crumb-icon" />
      </button>
    </div>
  );
}

export function ProjectSwitcherPopover() {
  const open = useStore((s) => s.switcherOpen);
  // 每次打开都是新挂载：过滤词、高亮、预览中的空间都从头来，不留上次的现场
  return open ? <SwitcherDialog /> : null;
}

/** 跨空间搜索时的一组结果：同一空间的匹配排在一起，空间名做小标题 */
interface Hit {
  spaceId: string;
  name: string;
  projects: Project[];
}

function SwitcherDialog() {
  const config = useStore((s) => s.config);
  const spaceId = useStore((s) => s.currentSpaceId);
  const currentId = useStore((s) => s.currentProjectId);
  const spaceAll = useStore((s) => s.spaceAll);
  const recentIds = useStore((s) => s.recentProjects);
  const railPinned = useStore((s) => s.railPinned);
  const sideHidden = useStore((s) => s.sidebarCollapsed || s.focusMode);
  const setSwitcherOpen = useStore((s) => s.setSwitcherOpen);
  const setRailPinned = useStore((s) => s.setRailPinned);
  const selectProject = useStore((s) => s.selectProject);
  const setSpaceAll = useStore((s) => s.setSpaceAll);
  const selectSpace = useStore((s) => s.selectSpace);
  const addSpace = useStore((s) => s.addSpace);
  const openSpaces = useStore((s) => s.openSpaces);
  const toggleSidebar = useStore((s) => s.toggleSidebar);

  const spaces = spacesOf(config);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const close = useCallback(() => setSwitcherOpen(false), [setSwitcherOpen]);

  // 左栏选中的空间只是「正在看」，不是「已切到」：右栏换成它的工程，store 里什么都不动。
  // 真正的切换只发生在右栏选了工程（或「全部工程」）那一下 —— 于是不会出现
  // 「为了看一眼别的空间有什么，先被扔进了它的某个工程」
  const [view, setView] = useState<string | null>(spaceId);
  const viewSpace = spaces.find((x) => x.id === view) ?? null;
  const viewProjects = useMemo(() => projectsOf(config, view), [config, view]);
  const viewingCurrent = view === spaceId;
  const { add: quickAdd, error: addError, clearError } = useQuickAdd(view);

  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();

  // 有过滤词时搜所有空间：记得工程名、不记得它在哪个空间是常态，
  // 只搜当前空间的话，还得先猜对空间再搜
  const hits = useMemo<Hit[]>(() => {
    if (!q) return [];
    const out: Hit[] = [];
    for (const sp of spaces) {
      const ps = projectsOf(config, sp.id)
        .map((p, i) => ({ p, i, score: fuzzyScore(p.name, q) }))
        .filter((x): x is { p: Project; i: number; score: number } => x.score !== null)
        .sort((a, b) => a.score - b.score || a.i - b.i)
        .map((x) => x.p);
      if (ps.length) out.push({ spaceId: sp.id, name: sp.name, projects: ps });
    }
    // 当前空间的结果排最前：同名时多半要的是手边这个
    return out.sort((a, b) => Number(b.spaceId === spaceId) - Number(a.spaceId === spaceId));
  }, [q, spaces, config, spaceId]);

  // 「最近」不含正在读的这个：它已经在面包屑上了，置顶它等于让回车什么都不做。
  // 停在「全部工程」时没有「正在读的工程」，就不排除；看别的空间时它本来就不在里面
  const recent = useMemo(() => {
    if (q || viewProjects.length < RECENT_MIN_PROJECTS) return [];
    const byId = new Map(viewProjects.map((p) => [p.id, p]));
    return recentIds
      .filter((id) => !viewingCurrent || spaceAll || id !== currentId)
      .map((id) => byId.get(id))
      .filter((p): p is Project => !!p)
      .slice(0, RECENT_MAX);
  }, [q, viewProjects, recentIds, viewingCurrent, spaceAll, currentId]);
  const showAll = !q && viewProjects.length > 1;

  // 可用键盘走到的项，顺序即显示顺序。同一个工程可能既在「最近」又在完整列表里，键加前缀区分
  const keys = useMemo(
    () =>
      q
        ? hits.flatMap((h) => h.projects.map((p) => `p:${p.id}`))
        : [
            ...(showAll ? ["all"] : []),
            ...recent.map((p) => `r:${p.id}`),
            ...viewProjects.map((p) => `p:${p.id}`),
          ],
    [q, hits, showAll, recent, viewProjects],
  );
  // 没手动移动过时停在哪：有过滤词是最匹配的那个；看当前空间时是上一个工程（⌘O 回车 = 来回切），
  // 再否则是正在读的；看别的空间时是那里上次用过的工程（←→ 换到它再回车 = 回到那个空间上次的现场）
  const fallback = (() => {
    if (q) return keys[0] ?? null;
    if (recent[0]) return `r:${recent[0].id}`;
    if (viewingCurrent) {
      if (spaceAll) return "all";
      if (currentId && keys.includes(`p:${currentId}`)) return `p:${currentId}`;
    } else {
      const last = recentIds.find((id) => viewProjects.some((p) => p.id === id));
      if (last) return `p:${last}`;
    }
    return keys.find((k) => k !== "all") ?? keys[0] ?? null;
  })();
  const [hi, setHi] = useState<string | null>(null);
  const cur = hi && keys.includes(hi) ? hi : fallback;

  function pick(key: string) {
    if (key === "all") {
      // 「全部工程」属于左栏正在看的那个空间：先切过去再进入
      if (view && !viewingCurrent) selectSpace(view);
      setSpaceAll(true);
    } else {
      // selectProject 自己处理跨空间，别先调 selectSpace（见 store 里它的注释）
      selectProject(key.slice(2));
    }
    close();
    // 侧栏收着时选完什么都看不到：顺手把栏 2 放出来，刚选的清单就在眼前
    if (sideHidden) toggleSidebar();
  }

  function viewSpaceOf(id: string) {
    setView(id);
    setQuery("");
    setHi(null);
  }

  // 只有键盘移动才把高亮项滚进视野。指针悬停也会改高亮，若也跟着滚，指向底边只露一半的那一项时
  // 列表会在指针下面挪动：按下与松开落在两个不同的工程上，click 不触发，
  // 拖动排序还停在「按下待拖」—— 于是点了没反应，再点一下反而拖了起来
  const scrollToHi = useRef(false);
  function move(delta: number) {
    if (keys.length === 0) return;
    const i = cur ? keys.indexOf(cur) : -1;
    scrollToHi.current = true;
    setHi(keys[(i + delta + keys.length) % keys.length]);
  }
  useEffect(() => {
    if (!scrollToHi.current) return;
    scrollToHi.current = false;
    boxRef.current?.querySelector(".psw-main .hi")?.scrollIntoView({ block: "nearest" });
  }, [cur]);

  function stepSpace(delta: number) {
    if (spaces.length === 0) return;
    const i = Math.max(0, spaces.findIndex((x) => x.id === view));
    viewSpaceOf(spaces[(i + delta + spaces.length) % spaces.length].id);
    requestAnimationFrame(() =>
      boxRef.current?.querySelector(".psw-spc.on")?.scrollIntoView({ block: "nearest" }),
    );
  }

  /** 指针停在某项上：改高亮。按着键时不改 —— 按下到松开之间的重渲染只会添乱 */
  function hover(e: ReactMouseEvent, key: string) {
    if (e.buttons === 0 && key !== cur) setHi(key);
  }

  // 新建空间：左栏底部就地变成输入框。建好后左栏转到它，右栏是它的空状态、「添加工程」就在手边；
  // 不立刻切过去 —— 空空间里没东西可读，切过去只会让栏 2 变空
  const [draft, setDraft] = useState<string | null>(null);
  const [draftErr, setDraftErr] = useState<string | null>(null);
  async function commitDraft() {
    const name = (draft ?? "").trim();
    if (!name) {
      setDraft(null);
      return;
    }
    try {
      const created = await addSpace(name);
      setDraft(null);
      viewSpaceOf(created.id);
      requestAnimationFrame(() => boxRef.current?.focus());
    } catch (e) {
      setDraftErr(errText(e));
    }
  }

  // 焦点不在弹框里时（比如刚改完名），Esc 仍要能收起它。
  // 弹框里的 Esc 由下面的 onKeyDown 处理并停止传播，到不了这里
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !boxRef.current?.contains(document.activeElement)) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  function onKeyDown(e: ReactKeyboardEvent) {
    const t = e.target as HTMLElement;
    // 改名、分组名、新建空间这些输入框的按键归它们自己
    if (t.tagName === "INPUT" && t !== inputRef.current) return;
    // 输入法选词中的回车、Esc 属于输入法，不是给弹框的
    if (e.nativeEvent.isComposing) return;
    // 焦点在弹框本身时直接打字：送回搜索框，这一键照常落进去（不 preventDefault）
    if (
      t === boxRef.current &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      (e.key.length === 1 || e.key === "Backspace")
    ) {
      inputRef.current?.focus();
      return;
    }
    if (e.key === "Escape") {
      // 只收起这一层，别把查找条、弹框之类的也一起关了
      e.stopPropagation();
      close();
    } else if (e.key === "ArrowDown") move(1);
    else if (e.key === "ArrowUp") move(-1);
    // ←→ 换左栏的空间。输入了过滤词时左右键归输入框挪光标 —— 那时结果本来就跨所有空间
    else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !query) {
      stepSpace(e.key === "ArrowRight" ? 1 : -1);
    } else if (e.key === "Enter") {
      if (cur) pick(cur);
    } else return;
    e.preventDefault();
  }

  // 按在弹框上不让按钮抢焦点：焦点要么在搜索框、要么在弹框本身，方向键与回车才接得住。
  // 输入框例外（改名、新建空间），它们要自己拿焦点；按在搜索框那一条上就回到搜索框
  function keepFocus(e: ReactMouseEvent) {
    const t = e.target as HTMLElement;
    if (t.tagName === "INPUT") return;
    e.preventDefault();
    if (t.closest(".psw-filter")) inputRef.current?.focus();
    else if (!boxRef.current?.contains(document.activeElement)) boxRef.current?.focus();
  }

  // 指针进了列表区就把焦点从搜索框挪到弹框本身（原因见文件头）。只动搜索框：
  // 改名、新建空间的输入框是用户自己点进去的，不能被指针路过时夺走
  function releaseInput() {
    if (document.activeElement === inputRef.current) boxRef.current?.focus({ preventScroll: true });
  }

  const projectRows = (ps: Project[], sid: string | null, flat: boolean) => (
    <ProjectList
      spaceId={sid}
      projects={ps}
      flat={flat}
      activeId={spaceAll ? null : currentId}
      hiId={cur?.startsWith("p:") ? cur.slice(2) : null}
      onHover={(e, id) => hover(e, `p:${id}`)}
      onPick={(id) => pick(`p:${id}`)}
    />
  );

  return (
    <ModalFrame
      ref={boxRef}
      className="psw-pop"
      aria-label={tr("Switch space and project")}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onMouseDown={keepFocus}
      onClose={close}
    >
      <label className="psw-filter">
        <Search size={ICON_LG} className="psw-filter-icon" />
        <input
          ref={inputRef}
          autoFocus
          value={query}
          spellCheck={false}
          placeholder={tr("Search projects in all spaces")}
          onChange={(e) => {
            setQuery(e.target.value);
            // 换了过滤词，原来手动停的位置多半已经不在结果里，回到最匹配的那个
            setHi(null);
          }}
        />
        <kbd className="psw-kbd">{kbd("⌘O")}</kbd>
      </label>

      <div className="psw-cols" onMouseMove={releaseInput}>
        {/* 左栏：空间。搜索时选中态让位 —— 结果不再属于某一个空间 */}
        <nav className="psw-side" aria-label={tr("Spaces")}>
          <div className="psw-sec">{tr("Spaces")}</div>
          <div className="psw-spaces">
            {spaces.map((sp) => (
              <button
                key={sp.id}
                className={`psw-spc${!q && sp.id === view ? " on" : ""}`}
                onClick={() => viewSpaceOf(sp.id)}
                title={sp.id === spaceId ? tr("{0} (current space)", sp.name) : sp.name}
              >
                <SpaceMark space={sp} size={18} />
                <span className="psw-spc-name">{sp.name}</span>
                {sp.id === spaceId && <span className="psw-spc-cur" aria-label={tr("Current space")} />}
                <span className="psw-spc-count">{projectsOf(config, sp.id).length}</span>
              </button>
            ))}
          </div>
          <div className="psw-side-foot">
            {draft === null ? (
              <button className="psw-spc act" onClick={() => setDraft("")}>
                <Plus size={ICON_MD} />
                <span className="psw-spc-name">{tr("New space")}</span>
              </button>
            ) : (
              <div className="psw-spc act drafting">
                <Plus size={ICON_MD} />
                <input
                  autoFocus
                  className="psw-draft"
                  value={draft}
                  placeholder={tr("Space name")}
                  onChange={(e) => {
                    setDraft(e.target.value);
                    setDraftErr(null);
                  }}
                  onBlur={() => void commitDraft()}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Enter") void commitDraft();
                    else if (e.key === "Escape") {
                      // 放弃这次输入，不连带关掉弹框
                      e.stopPropagation();
                      setDraft(null);
                      setDraftErr(null);
                      requestAnimationFrame(() => boxRef.current?.focus());
                    } else return;
                    e.preventDefault();
                  }}
                />
              </div>
            )}
            {draftErr && <div className="psw-side-err">{draftErr}</div>}
            <button
              className="psw-spc act"
              onClick={() => {
                openSpaces(null);
                close();
              }}
            >
              <Settings2 size={ICON_MD} />
              <span className="psw-spc-name">{tr("Manage spaces…")}</span>
            </button>
          </div>
        </nav>

        {/* 右栏：左栏那个空间的工程；有过滤词时是所有空间的匹配 */}
        <div className="psw-main">
          {q ? (
            hits.length > 0 ? (
              hits.map((h) => (
                <Fragment key={h.spaceId}>
                  <div className="psw-sec">{h.name}</div>
                  {projectRows(h.projects, h.spaceId, true)}
                </Fragment>
              ))
            ) : (
              <div className="psw-none">{tr("No project name matches “{0}”", query.trim())}</div>
            )
          ) : viewProjects.length === 0 ? (
            <div className="rail-empty">
              {viewSpace ? tr("“{0}” has no projects yet", viewSpace.name) : tr("Choose a folder that contains Markdown to start reading")}
              <button className="rail-empty-add" onClick={quickAdd}>
                {tr("Add project")}
              </button>
            </div>
          ) : (
            <>
              {showAll && (
                <AllProjectsRow
                  count={viewProjects.length}
                  active={viewingCurrent && spaceAll}
                  hi={cur === "all"}
                  onClick={() => pick("all")}
                  onMouseMove={(e) => hover(e, "all")}
                />
              )}
              {recent.length > 0 && (
                <>
                  <div className="psw-sec">{tr("Recent")}</div>
                  {recent.map((p) => (
                    <ProjectRow
                      key={p.id}
                      project={p}
                      active={false}
                      hi={cur === `r:${p.id}`}
                      onClick={() => pick(`r:${p.id}`)}
                      onMouseMove={(e) => hover(e, `r:${p.id}`)}
                    />
                  ))}
                  <div className="psw-sec">{tr("All")}</div>
                </>
              )}
              {!recent.length && showAll && <div className="psw-gap" />}
              {projectRows(viewProjects, view, false)}
            </>
          )}
          {addError && (
            <button className="rail-error" onClick={clearError} title={tr("Click to dismiss")}>
              {addError}
            </button>
          )}
        </div>
      </div>

      <div className="psw-foot" onMouseMove={releaseInput}>
        <span className="psw-hint">
          <kbd>↑↓</kbd>{tr(" project")}
        </span>
        <span className="psw-hint">
          <kbd>←→</kbd>{tr(" space")}
        </span>
        <span className="psw-hint">
          <kbd>↵</kbd>{tr(" open")}
        </span>
        <span className="psw-foot-sp" />
        {viewProjects.length > 0 && !q && (
          <button
            className="psw-foot-btn"
            onClick={quickAdd}
            title={tr("Mount one or more folders in “{0}”", viewSpace?.name ?? "")}
          >
            <Plus size={ICON_MD} />
            {tr("Add project")}
          </button>
        )}
        {/* 钉住后列表常驻成栏 1；已钉住时（此刻弹框是 ⌘O 或栏 1 顶部叫出来的）给反向的出口 */}
        <button
          className="psw-foot-btn icon"
          onClick={() => setRailPinned(!railPinned)}
          title={railPinned ? tr("Unpin and use the switcher instead") : tr("Pin as sidebar: keep the project list on the far left")}
          aria-label={railPinned ? tr("Unpin") : tr("Pin as sidebar")}
        >
          {railPinned ? <PinOff size={ICON_MD} /> : <Pin size={ICON_MD} />}
        </button>
      </div>
    </ModalFrame>
  );
}
