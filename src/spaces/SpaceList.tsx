/**
 * 空间列表：一行一个空间。行只做两件事 —— 进入详情、拖动排序。
 * 改名 / 删除全部收进详情，免得每行挂一排小图标，既难点中又分散注意力。
 *
 * 之前是卡片网格，拖动时卡片要跨行换位，整块网格跟着跳；单行列表只在一条轴上让位，
 * 和栏 1 的工程顺序也是同一个方向，拖完一眼能对上。
 */
import { tr } from "../i18n";
import { AlertTriangle, ChevronRight, GripVertical } from "lucide-react";
import { ICON_MD, ICON_SM } from "../ui/iconSize";

import { errText } from "../api";
import { projectsOf, spacesOf, useStore } from "../store";
import type { Space } from "../types";
import { SpaceMark } from "../ui/SpaceMark";
import { moveItem, SortableList, useSortableItem } from "../ui/Sortable";

interface Props {
  onError: (msg: string | null) => void;
}

/** 至少有一个空间（Rust 侧保证），所以这里没有空状态；新建在空间 / 工程切换框的左栏底部。 */
export function SpaceList({ onError }: Props) {
  const spaces = useStore((s) => spacesOf(s.config));
  const reorderSpaces = useStore((s) => s.reorderSpaces);
  const ids = spaces.map((s) => s.id);

  return (
    <div className="slist">
      <SortableList
        ids={ids}
        axis="y"
        onMove={(_a, _o, from, to) =>
          void reorderSpaces(moveItem(ids, from, to)).catch((e) => onError(errText(e)))
        }
      >
        {spaces.map((s) => (
          <SpaceRow key={s.id} space={s} />
        ))}
      </SortableList>
    </div>
  );
}

function SpaceRow({ space }: { space: Space }) {
  const openSpaces = useStore((s) => s.openSpaces);
  const current = useStore((s) => s.currentSpaceId === space.id);
  const count = useStore((s) => projectsOf(s.config, space.id).length);
  const broken = useStore(
    (s) => projectsOf(s.config, space.id).filter((p) => s.brokenIds.has(p.id)).length,
  );
  const { setNodeRef, style, isDragging, listeners } = useSortableItem(space.id);

  return (
    <button
      ref={setNodeRef}
      className={`srow${isDragging ? " dragging" : ""}`}
      style={style}
      onClick={() => openSpaces(space.id)}
      {...listeners}
    >
      {/* 整行都能拖，把手只是告诉人「这里能拖」 */}
      <span className="srow-grip" aria-hidden>
        <GripVertical size={ICON_MD} />
      </span>
      <SpaceMark space={space} size={28} />
      <div className="srow-main">
        <div className="srow-name">
          {space.name}
          {current && <span className="srow-cur">{tr("Current")}</span>}
        </div>
        <div className="srow-meta">
          {tr("{0} {0|project|projects}", count)}
          {broken > 0 && (
            <span className="srow-warn">
              <AlertTriangle size={ICON_SM} />
              {tr("{0} missing", broken)}
            </span>
          )}
        </div>
      </div>
      <ChevronRight size={ICON_MD} className="srow-go" />
    </button>
  );
}
