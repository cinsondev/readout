/**
 * 拖动排序的唯一实现：标签栏、栏 1 的工程、空间管理的空间列表都走这里。
 *
 * 之前三处各配一份 dnd-kit，参数各不相同，空间卡片还因为 CSS 里的 transform 过渡
 * 和 dnd-kit 的内联位移打架，被拖的卡片追着指针一顿一顿地抖。收成一处后统一了：
 * - 只沿一条轴移动、不出父容器，列表项不会被拖到奇怪的地方；
 * - 位移用 Translate 不用 Transform：后者带缩放，宽高不一的项（标签、分组标题）会被拉伸；
 * - 让位动画同一条曲线，被拖的那项自己没有过渡，紧跟指针；
 * - 松手那一下的 click 在这里吞掉，否则会顺手打开 / 切到被拖的那一项。
 * 条目上不要再写 transform 的 CSS 过渡，会和这里的内联过渡叠在一起。
 */
import type { CSSProperties, ReactNode } from "react";
import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  restrictToHorizontalAxis,
  restrictToParentElement,
  restrictToVerticalAxis,
} from "@dnd-kit/modifiers";
import {
  horizontalListSortingStrategy,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

import "./Sortable.css";

const MODIFIERS = {
  x: [restrictToHorizontalAxis, restrictToParentElement],
  y: [restrictToVerticalAxis, restrictToParentElement],
};
const STRATEGY = { x: horizontalListSortingStrategy, y: verticalListSortingStrategy };
/** 让位动画：快起慢收，比 dnd-kit 默认的 250ms ease 跟手 */
const TRANSITION = { duration: 200, easing: "cubic-bezier(0.25, 1, 0.5, 1)" };

/** 松手后紧跟的那次 click 不算点击。捕获阶段拦下，下一轮事件循环撤掉，不影响之后的真点击 */
function swallowNextClick() {
  const stop = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener("click", stop, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", stop, { capture: true }));
}

export function SortableList({
  ids,
  axis,
  onMove,
  onActiveChange,
  children,
}: {
  /** 当前顺序下每一项的 id，与渲染顺序一致 */
  ids: string[];
  axis: "x" | "y";
  /** 松手且位置变了才调；from / to 是 ids 里的下标 */
  onMove: (activeId: string, overId: string, from: number, to: number) => void;
  /** 拖动开始 / 结束。拖动中要藏起悬停提示之类的用它 */
  onActiveChange?: (id: string | null) => void;
  children: ReactNode;
}) {
  // 只认指针，不做键盘排序：条目多是按钮，Enter / 空格要留给它们自己（打开、切换）。
  // 移动几像素才算拖：按下就切换的标签、单击就打开的行都因此不受影响
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  const end = (id: string | null) => {
    document.body.classList.remove("sorting");
    onActiveChange?.(id);
  };

  function onDragEnd(e: DragEndEvent) {
    end(null);
    swallowNextClick();
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from >= 0 && to >= 0) onMove(String(active.id), String(over.id), from, to);
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={MODIFIERS[axis]}
      onDragStart={(e) => {
        // 拖动期间全局是「抓着」的手形，指针滑过别的元素也不变回箭头
        document.body.classList.add("sorting");
        onActiveChange?.(String(e.active.id));
      }}
      onDragEnd={onDragEnd}
      onDragCancel={() => end(null)}
    >
      <SortableContext items={ids} strategy={STRATEGY[axis]}>
        {children}
      </SortableContext>
    </DndContext>
  );
}

/**
 * 列表里的一项。返回值直接铺到条目元素上：`ref={setNodeRef} style={style} {...listeners}`。
 * 不给 dnd-kit 的 attributes：那套 role / tabIndex / 读屏说明是为键盘排序准备的，没有键盘排序就是误导。
 * fixed：能被放、不能被拖（栏 1 的分组标题、正在改名的一行）。
 */
export function useSortableItem(id: string, opts: { fixed?: boolean } = {}) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled: opts.fixed ? { draggable: true } : false,
    transition: TRANSITION,
  });
  const style: CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition,
    // 被拖的那项浮在别的项之上；position 让 z-index 生效
    ...(isDragging ? { position: "relative", zIndex: 2 } : null),
  };
  return { setNodeRef, style, isDragging, listeners };
}

/** 不需要自己拿 hook 结果的条目用这个包一层：只挂指针监听，里面的按钮照常聚焦。 */
export function SortableItem({
  id,
  fixed,
  className,
  children,
}: {
  id: string;
  fixed?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { setNodeRef, style, isDragging, listeners } = useSortableItem(id, { fixed });
  return (
    <div
      ref={setNodeRef}
      className={`${className ?? ""}${isDragging ? " dragging" : ""}`}
      style={style}
      {...listeners}
    >
      {children}
    </div>
  );
}

/** 给 SortableList 的 onMove 用：按下标挪一项，返回新数组 */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  const next = list.slice();
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

