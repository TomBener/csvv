// 表格视图：虚拟滚动，固定列，长文本换行，点单元格就地编辑
import { memo, useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Settings } from "../src/protocol";
import type { Row } from "./conn";
import { FieldEditor } from "./FieldEditor";
import { Menu } from "./Menu";

const ROWNUM = 52;

export interface TableActions {
  setCell(rowId: number, col: number, value: string): void;
  /** 触屏上点单元格：弹框编辑 */
  editTouch(rowId: number, col: number): void;
  openRecord(rowId: number): void;
  sort(col: string, dir: "asc" | "desc" | null): void;
  togglePin(col: string): void;
  hide(col: string): void;
  filter(col: number): void;
  setWidth(col: string, width: number): void;
}

interface Layout {
  cols: number[];
  widths: number[];
  /** 固定列的 left；不固定的为 -1 */
  lefts: number[];
  wrap: boolean;
  readOnly: boolean;
}

interface Props {
  columns: string[];
  rows: Row[];
  cols: number[];
  pinnedCount: number;
  widthOf: (col: number) => number;
  settings: Settings;
  pending: Map<string, string>;
  readOnly: boolean;
  actions: TableActions;
  scrollToRow: number | null;
}

export function Table(p: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<{ rowId: number; col: number } | null>(null);
  const [drag, setDrag] = useState<{ col: number; width: number } | null>(null);

  const layout: Layout = useMemo(() => {
    const widths = p.cols.map((c) => (drag?.col === c ? drag.width : p.widthOf(c)));
    let left = ROWNUM;
    const lefts = p.cols.map((_, k) => {
      if (k >= p.pinnedCount) return -1;
      const l = left;
      left += widths[k]!;
      return l;
    });
    return { cols: p.cols, widths, lefts, wrap: p.settings.wrap, readOnly: p.readOnly };
  }, [p.cols, p.pinnedCount, p.widthOf, drag, p.settings.wrap, p.readOnly]);

  const rowsRef = useRef(p.rows);
  rowsRef.current = p.rows;
  const v = useVirtualizer({
    count: p.rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => (p.settings.wrap ? 52 : 33),
    overscan: 8,
    getItemKey: (i) => rowsRef.current[i]?.id ?? i,
  });

  // 换行开关改变行高，重新量
  useEffect(() => v.measure(), [p.settings.wrap, layout.widths]);

  useEffect(() => {
    if (p.scrollToRow === null) return;
    const i = p.rows.findIndex((r) => r.id === p.scrollToRow);
    if (i >= 0) v.scrollToIndex(i, { align: "center" });
  }, [p.scrollToRow]);

  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const cell = useMemo(
    () => ({
      edit: (rowId: number, col: number, e: MouseEvent) => {
        const type = (e as PointerEvent).pointerType;
        const touch = type ? type === "touch" : matchMedia("(pointer: coarse)").matches;
        if (touch) p.actions.editTouch(rowId, col);
        else setEditing({ rowId, col });
      },
      done: (rowId: number, col: number) =>
        setEditing((cur) => (cur && cur.rowId === rowId && cur.col === col ? null : cur)),
      tab: (rowId: number, col: number, back: boolean) => {
        const cols = layoutRef.current.cols;
        const k = cols.indexOf(col) + (back ? -1 : 1);
        setEditing(k >= 0 && k < cols.length ? { rowId, col: cols[k]! } : null);
      },
    }),
    [],
  );

  const items = v.getVirtualItems();
  const padTop = items[0]?.start ?? 0;
  const padBottom = v.getTotalSize() - (items.at(-1)?.end ?? 0);
  const total = ROWNUM + layout.widths.reduce((a, b) => a + b, 0);
  const span = p.cols.length + 1;

  const startResize = (e: RPointerEvent<HTMLSpanElement>, col: number, width: number) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    let w = width;
    const move = (ev: PointerEvent) => {
      w = Math.max(60, Math.min(1200, Math.round(width + ev.clientX - startX)));
      setDrag({ col, width: w });
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      setDrag(null);
      if (w !== width) p.actions.setWidth(p.columns[col]!, w);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  return (
    <div className="scroller" ref={scrollRef} tabIndex={-1}>
      <table className={p.settings.wrap ? "grid wrap" : "grid"} style={{ width: total }}>
        <colgroup>
          <col style={{ width: ROWNUM }} />
          {layout.widths.map((w, k) => (
            <col key={p.cols[k]} style={{ width: w }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th scope="col" className="rownum pin" style={{ left: 0 }}>
              <span className="visually-hidden">行号</span>
            </th>
            {p.cols.map((c, k) => {
              const name = p.columns[c]!;
              const sorted = p.settings.sort?.col === name ? p.settings.sort.dir : null;
              const pinned = layout.lefts[k]! >= 0;
              return (
                <th
                  key={c}
                  scope="col"
                  className={pinned ? (k === p.pinnedCount - 1 ? "pin pin-last" : "pin") : undefined}
                  style={pinned ? { left: layout.lefts[k] } : undefined}
                  aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                >
                  <Menu
                    triggerClass="th-btn"
                    trigger={
                      <>
                        <span className="th-name">{name}</span>
                        {sorted && <span aria-hidden="true">{sorted === "asc" ? "↑" : "↓"}</span>}
                      </>
                    }
                  >
                    {(close) => {
                      const run = (fn: () => void) => () => {
                        close();
                        fn();
                      };
                      return (
                        <>
                          <button type="button" onClick={run(() => p.actions.sort(name, "asc"))}>升序排列</button>
                          <button type="button" onClick={run(() => p.actions.sort(name, "desc"))}>降序排列</button>
                          {sorted && (
                            <button type="button" onClick={run(() => p.actions.sort(name, null))}>取消排序</button>
                          )}
                          <hr aria-hidden="true" />
                          <button type="button" onClick={run(() => p.actions.filter(c))}>按这一列筛选</button>
                          <button type="button" onClick={run(() => p.actions.togglePin(name))}>
                            {pinned ? "取消固定" : "固定在左边"}
                          </button>
                          <button type="button" onClick={run(() => p.actions.hide(name))}>隐藏这一列</button>
                        </>
                      );
                    }}
                  </Menu>
                  <span
                    className="resizer"
                    aria-hidden="true"
                    onPointerDown={(e) => startResize(e, c, layout.widths[k]!)}
                  />
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {padTop > 0 && (
            <tr className="spacer" style={{ height: padTop }}>
              <td colSpan={span} />
            </tr>
          )}
          {items.map((it) => {
            const row = p.rows[it.index]!;
            let pend: Record<number, string> | undefined;
            if (p.pending.size) {
              for (const c of p.cols) {
                const val = p.pending.get(`${row.id}:${c}`);
                if (val !== undefined) (pend ??= {})[c] = val;
              }
            }
            return (
              <RowView
                key={row.id}
                row={row}
                index={it.index}
                layout={layout}
                pend={pend}
                editingCol={editing?.rowId === row.id ? editing.col : -1}
                measure={v.measureElement}
                actions={p.actions}
                cell={cell}
              />
            );
          })}
          {padBottom > 0 && (
            <tr className="spacer" style={{ height: padBottom }}>
              <td colSpan={span} />
            </tr>
          )}
        </tbody>
      </table>
      {p.rows.length === 0 && <p className="empty">没有符合条件的行</p>}
    </div>
  );
}

interface RowProps {
  row: Row;
  index: number;
  layout: Layout;
  pend: Record<number, string> | undefined;
  editingCol: number;
  measure: (el: Element | null) => void;
  actions: TableActions;
  cell: {
    edit(rowId: number, col: number, e: MouseEvent): void;
    done(rowId: number, col: number): void;
    tab(rowId: number, col: number, back: boolean): void;
  };
}

const RowView = memo(function RowView({ row, index, layout, pend, editingCol, measure, actions, cell }: RowProps) {
  return (
    <tr data-index={index} ref={measure}>
      <th scope="row" className="rownum pin" style={{ left: 0 }}>
        <button type="button" className="rownum-btn" onClick={() => actions.openRecord(row.id)} title="打开这一条">
          {index + 1}
        </button>
      </th>
      {layout.cols.map((c, k) => {
        const value = pend?.[c] ?? row.fields[c] ?? "";
        const left = layout.lefts[k]!;
        const cls = [left >= 0 ? "pin" : "", left >= 0 && layout.lefts[k + 1] === -1 ? "pin-last" : "", pend?.[c] !== undefined ? "saving" : ""]
          .filter(Boolean)
          .join(" ");
        const isEditing = editingCol === c;
        return (
          <td
            key={c}
            className={(cls + (isEditing ? " editing" : "")).trim() || undefined}
            style={left >= 0 ? { left } : undefined}
            onClick={isEditing ? undefined : (e) => cell.edit(row.id, c, e.nativeEvent)}
          >
            <div className="cell">{value}</div>
            {isEditing && (
              <FieldEditor
                className="cell-editor"
                label="编辑单元格"
                value={value}
                enterCommits
                autoFocus
                readOnly={layout.readOnly}
                onCommit={(v) => actions.setCell(row.id, c, v)}
                onDone={() => cell.done(row.id, c)}
                onTab={(back) => cell.tab(row.id, c, back)}
              />
            )}
          </td>
        );
      })}
    </tr>
  );
});
