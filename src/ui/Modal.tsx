/**
 * 通用弹框 —— 应用里所有浮层对话的统一容器。
 *
 * 分两层：
 * - `ModalFrame`：只有遮罩 + 框本身，管尺寸、位置、字号、进场动画。
 *   头部长得不一样的弹框（空间 / 工程切换框的头是搜索框）直接用它，自己排内容。
 * - `Modal`：Frame + 标题栏 / 滚动 body / 底部条 + Esc 栈，常规弹框都用这个。
 * 两者共用同一个框，于是空间管理、切换框、设置……开出来是同一副开本、同一个位置、同一套字号，
 * 不会一个贴上方、一个居中，一个大一个小。
 *
 * **尺寸是固定的**（见 Modal.css 的 --modal-w / --modal-h），不随内容伸缩：
 * 弹框内容常随操作变化（列表空 → 有 12 项、网格 → 详情），若让高度跟着内容走，
 * 每次操作整个框都会跳一下，按钮位置也跟着漂。固定住之后 body 区自己滚动，
 * 框的边界始终稳定，后续新增别的弹框也自动是同一副尺寸。
 *
 * 交互约定与 ⌘K 浮层一致：点遮罩关、Esc 关、内容区点击不冒泡。
 */
import { tr } from "../i18n";
import { useEffect, useRef, type HTMLAttributes, type ReactNode, type Ref } from "react";
import { X } from "lucide-react";
import { ICON_LG } from "./iconSize";

import "./Modal.css";

interface ModalProps {
  open: boolean;
  /** 标题区。传节点而不是字符串，方便塞返回按钮之类的前缀。 */
  title: ReactNode;
  /** 标题栏右侧的操作区，排在关闭按钮之前。 */
  actions?: ReactNode;
  /** 底部条。不传就不占位。 */
  footer?: ReactNode;
  /** 叠在另一个弹框之上（如从空间管理里再开一个选择器）。 */
  elevated?: boolean;
  /** 挂在弹框本体上，给需要自己排 body 的弹框（如设置页的左右分栏）覆写内边距用。 */
  className?: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * 当前开着的弹框，按打开顺序。Esc 只关最上面那一层：
 * 每个弹框都在 window 上听 Esc，同一目标上的监听器彼此拦不住，
 * 不加这个判断的话叠着的两层会被一次 Esc 一起关掉。
 */
const openStack: symbol[] = [];

interface FrameProps extends Omit<HTMLAttributes<HTMLDivElement>, "className"> {
  /** 叠在另一个弹框之上（如从空间管理里再开一个选择器）。 */
  elevated?: boolean;
  /** 挂在框本体上，给需要自己排内容的弹框覆写内部布局用 —— 尺寸与位置别在这里改。 */
  className?: string;
  /** 点遮罩。按下就关，不等松开，与菜单「点外面就关」一个手感。 */
  onClose: () => void;
  ref?: Ref<HTMLDivElement>;
}

/** 遮罩 + 框。Esc 不在这一层管：切换框要自己分辨按键落在搜索框、改名框还是列表上 */
export function ModalFrame({
  elevated,
  className,
  onClose,
  onMouseDown,
  ref,
  children,
  ...rest
}: FrameProps) {
  return (
    <div className={`modal-overlay${elevated ? " elevated" : ""}`} onMouseDown={onClose}>
      <div
        ref={ref}
        className={className ? `modal ${className}` : "modal"}
        role="dialog"
        aria-modal="true"
        {...rest}
        onMouseDown={(e) => {
          e.stopPropagation();
          onMouseDown?.(e);
        }}
      >
        {children}
      </div>
    </div>
  );
}

export function Modal({
  open,
  title,
  actions,
  footer,
  elevated,
  className,
  onClose,
  children,
}: ModalProps) {
  // onClose 经 ref 取：调用方多半每次渲染都传一个新函数，若让它进依赖，
  // 底下那层一重渲染就会重新入栈、排到上面那层的前头，Esc 就关错了层
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Esc 关闭。挂在 window 上而不是弹框元素上，
  // 保证焦点在框内任意输入框时也生效。
  useEffect(() => {
    if (!open) return;
    const me = Symbol();
    openStack.push(me);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && openStack[openStack.length - 1] === me) {
        e.stopPropagation();
        closeRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      openStack.splice(openStack.indexOf(me), 1);
    };
  }, [open]);

  if (!open) return null;

  return (
    <ModalFrame elevated={elevated} className={className} onClose={onClose}>
      <header className="modal-head">
        <div className="modal-title">{title}</div>
        {actions}
        <button className="modal-close" onClick={onClose} title={tr("Close (Esc)")}>
          <X size={ICON_LG} />
        </button>
      </header>

      <div className="modal-body">{children}</div>

      {footer && <footer className="modal-foot">{footer}</footer>}
    </ModalFrame>
  );
}
