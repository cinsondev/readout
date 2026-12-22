/**
 * 栏 3 右侧面板：「目录 | 标注」两段切换。两者都是「这篇文档的索引」，放同一个位置
 * 用户只需要记一个地方；标注段带计数，不打开也知道这篇标过多少。
 * 切换状态在 store（`sidePanel`），⇧⌘M 也能切。
 *
 * 面板出不出现不在这里判断：工具栏的「目录」按钮也要知道答案，判断收在 `useTocPanel`，
 * 结论经 `open` 传进来。开关只有正文工具栏最右那一个按钮（和 ⌥⌘B），面板里不再放收起按钮 ——
 * 两处都能关、却只有一处能开，用户关掉以后得去找另一个地方才开得回来。
 *
 * 展开 / 收起是一道宽度过渡（外层 `.sp-slot` 从 0 到 tocW），内层 `nav` 宽度不变、贴右对齐，
 * 看起来是整栏从右边滑进滑出，而不是内容跟着宽度一路重排折行。收起时内容要留到滑完才卸载，
 * 否则第一帧就空了，等于没有动画。过渡只在用户手动切换时开（store 的 `animateToc`）：
 * 换篇时短文自动收起若也滑一下，每次切标签右边都在动。
 */
import { tr } from "../i18n";
import { useEffect, useState } from "react";

import { TOC_DEFAULT, useStore } from "../store";
import { Resizer } from "../layout/Resizer";
import { useDocMarks } from "../lib/marks";
import type { Mark } from "../types";
import { MarksPanel } from "./MarksPanel";
import { Toc } from "./Toc";
import type { Heading } from "./useTocPanel";

import "./Toc.css";
import { kbd } from "../lib/keys";

/** 目录/标注栏的最小 / 最大宽度。再窄放不下标题，再宽挤正文。 */
const TOC_MIN = 160;
const TOC_MAX = 400;

/** 收起后多久卸载内容：略长于 --sidebar-dur（0.22s），滑完再拆 */
const UNMOUNT_MS = 260;

interface Props {
  /** 面板此刻是否该出现（useTocPanel 的结论） */
  open: boolean;
  container: HTMLElement | null;
  scroller: HTMLElement | null;
  /** 正文文本，变了就重算标注的失效状态 */
  deps: unknown;
  /** 这篇的章节标题，由 useTocPanel 抓好传进来 */
  headings: Heading[];
  projectId: string;
  rel: string;
  transient: boolean;
  /** 文件原文，标注「复制给 agent」时算行号用 */
  source: string | null;
  /** 打开某条高亮的批注气泡 */
  onEdit: (mark: Mark) => void;
}

export function SidePanel({
  open,
  container,
  scroller,
  deps,
  headings,
  projectId,
  rel,
  transient,
  source,
  onEdit,
}: Props) {
  const panel = useStore((s) => s.sidePanel);
  const setPanel = useStore((s) => s.setSidePanel);
  const tocW = useStore((s) => s.tocW);
  const setTocW = useStore((s) => s.setTocW);
  const marks = useDocMarks(projectId, rel);
  // 收起后还挂着的那一小段：内容陪着滑出去，滑完再卸载。收着时不挂 Toc / MarksPanel，
  // 它们各自监听滚动、重算失效标注，藏起来还跑是白费
  const [alive, setAlive] = useState(open);
  useEffect(() => {
    if (open) {
      setAlive(true);
      return;
    }
    const t = window.setTimeout(() => setAlive(false), UNMOUNT_MS);
    return () => window.clearTimeout(t);
  }, [open]);

  return (
    <>
      {open && (
        <Resizer
          width={tocW}
          min={TOC_MIN}
          max={TOC_MAX}
          initial={TOC_DEFAULT}
          reverse
          onResize={(w) => setTocW(w)}
        />
      )}
      <div className={`sp-slot${open ? " open" : ""}`} style={{ width: open ? tocW : 0 }} inert={!open}>
        {(open || alive) && (
          <nav className={`toc${panel === "marks" ? " toc-marks" : ""}`} style={{ width: tocW }}>
            <div className="sp-head" role="tablist">
              <button
                role="tab"
                className={`sp-seg${panel === "toc" ? " on" : ""}`}
                aria-selected={panel === "toc"}
                onClick={() => setPanel("toc")}
              >
                {tr("Outline")}
              </button>
              <button
                role="tab"
                className={`sp-seg${panel === "marks" ? " on" : ""}`}
                aria-selected={panel === "marks"}
                onClick={() => setPanel("marks")}
                title={kbd(tr("Highlights and notes in this document (⇧⌘M)"))}
              >
                {tr("Highlights")}
                {marks.length > 0 && <span className="sp-count">{marks.length}</span>}
              </button>
            </div>
            {panel === "toc" ? (
              <Toc container={container} items={headings} />
            ) : (
              <MarksPanel
                container={container}
                scroller={scroller}
                deps={deps}
                projectId={projectId}
                rel={rel}
                transient={transient}
                source={source}
                onEdit={onEdit}
              />
            )}
          </nav>
        )}
      </div>
    </>
  );
}
