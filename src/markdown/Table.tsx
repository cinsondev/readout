/**
 * 正文表格。
 *
 * 列宽规则在 tableLayout.ts 里按 hast 预先算好（哪列整列不折、哪列可折、最小多宽），
 * 这里把结果以类名 + CSS 变量挂到每个单元格上。走 cloneElement 而不是渲染后改 DOM：
 * 单元格归 React 管，手动加的类名会在下次更新时被冲掉。
 *
 * 宽表的阅读辅助：行悬停高亮帮视线横向跟行；出现横向滚动时冻结标签型的首列；
 * 溢出或列数多时悬停给全屏按钮，在铺满窗口的查看器里按自然宽度看。
 */
import { tr } from "../i18n";
import {
  Children,
  cloneElement,
  isValidElement,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { Components } from "react-markdown";
import { Maximize2 } from "lucide-react";
import { ICON_SM } from "../ui/iconSize";

import { lineEndOf, lineOf } from "./hast";
import { planTable, type TablePlan } from "./tableLayout";
import { TableViewer } from "./TableViewer";

import "./Table.css";

type CellProps = { className?: string; style?: CSSProperties; children?: ReactNode };

/** 按列计划给单元格加类名与宽度变量。GFM 表格第一段是 thead，没有合并单元格。 */
function decorate(children: ReactNode, plan: TablePlan): ReactNode {
  let section = 0;
  return Children.map(children, (sec) => {
    if (!isValidElement<CellProps>(sec)) return sec;
    const head = section++ === 0;
    return cloneElement(
      sec,
      undefined,
      Children.map(sec.props.children, (row) => {
        if (!isValidElement<CellProps>(row)) return row;
        let col = 0;
        return cloneElement(
          row,
          undefined,
          Children.map(row.props.children, (cell) => {
            if (!isValidElement<CellProps>(cell)) return cell;
            const i = col++;
            const c = plan.cols[i];
            if (!c) return cell;
            const cls: string[] = [];
            const vars: Record<string, string> = {};
            // head 列：表头可折（取平衡的两行），内容整列不折
            const wrap = c.kind === "long" || (c.kind === "head" && head);
            cls.push(wrap ? "tb-w" : "tb-nw");
            if (wrap && c.minEm) vars["--tb-min"] = `${c.minEm}em`;
            if (c.wideEm) vars["--tb-wide"] = `${c.wideEm}em`;
            if (i === 0 && plan.freeze) cls.push("tb-fz");
            return cloneElement(cell, {
              className: [cell.props.className, ...cls].filter(Boolean).join(" "),
              style: { ...cell.props.style, ...vars },
            });
          }),
        );
      }),
    );
  });
}

/** 表格之前最近的标题，给全屏查看器当标题。与 Mermaid 的 collectDiagrams 同一个思路：DOM 顺序就是真源。 */
function sectionOf(el: Element): string {
  const root = el.closest(".markdown-body") ?? document;
  let section = "";
  for (const n of root.querySelectorAll("h1, h2, h3, h4, h5, h6, .md-table-wrap")) {
    if (n === el) break;
    if (!n.classList.contains("md-table-wrap")) section = n.textContent?.trim() ?? "";
  }
  return section;
}

export const MdTable: Components["table"] = ({ children, node }) => {
  const plan = useMemo(() => planTable(node), [node]);
  const body = useMemo(() => decorate(children, plan), [children, plan]);

  const wrapRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const [overflow, setOverflow] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  /** 打开时记下的标题；null = 没开 */
  const [viewing, setViewing] = useState<string | null>(null);

  // 溢出只能量出来：同一张表在宽窗口里放得下、窄窗口里就要滚。容器与表格任一变了都重量
  useLayoutEffect(() => {
    const sc = scrollRef.current;
    const tb = tableRef.current;
    if (!sc || !tb) return;
    const measure = () => {
      setOverflow(tb.offsetWidth > sc.clientWidth + 1);
      setScrolled(sc.scrollLeft > 0);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(sc);
    ro.observe(tb);
    return () => ro.disconnect();
  }, []);

  const close = useCallback(() => setViewing(null), []);
  const open = () => {
    if (wrapRef.current) setViewing(sectionOf(wrapRef.current));
  };

  const cls = ["md-table-wrap"];
  if (overflow && plan.freeze) cls.push("is-freeze");
  if (scrolled) cls.push("is-scrolled");

  return (
    <div className={cls.join(" ")} ref={wrapRef} data-line={lineOf(node)} data-line-end={lineEndOf(node)}>
      <div
        className="md-table-scroll"
        ref={scrollRef}
        onScroll={(e) => setScrolled(e.currentTarget.scrollLeft > 0)}
      >
        <table className="md-table" ref={tableRef}>
          {body}
        </table>
      </div>
      {(overflow || plan.many) && (
        <div className="tb-actions">
          <button className="dg-btn" onClick={open} title={tr("View table full screen")}>
            <Maximize2 size={ICON_SM} />
          </button>
        </div>
      )}
      {viewing !== null && (
        <TableViewer title={viewing} plan={plan} onClose={close}>
          {body}
        </TableViewer>
      )}
    </div>
  );
};
