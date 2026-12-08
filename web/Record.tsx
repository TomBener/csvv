// 单条记录视图：一行的字段竖着排，上下翻
import { useEffect } from "react";
import type { Settings } from "../src/protocol";
import type { Row } from "./conn";
import { FieldEditor } from "./FieldEditor";

interface Props {
  columns: string[];
  /** 当前排序、筛选之后的行，用来上下翻 */
  rows: Row[];
  row: Row | null;
  settings: Settings;
  pending: Map<string, string>;
  readOnly: boolean;
  focusFirst: boolean;
  /** 返回按钮上写的视图名 */
  backLabel: string;
  go: (rowId: number) => void;
  back: () => void;
  setCell: (rowId: number, col: number, value: string) => void;
  remove: (rowId: number, nextId: number | null) => void;
}

function isTyping(t: EventTarget | null) {
  return t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
}

export function RecordView(p: Props) {
  const idx = p.row ? p.rows.findIndex((r) => r.id === p.row!.id) : -1;
  const prev = idx > 0 ? p.rows[idx - 1] : idx === -1 ? p.rows.at(-1) : undefined;
  const next = idx >= 0 ? p.rows[idx + 1] : p.rows[0];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if ((e.key === "ArrowLeft" || e.key === "k") && prev) p.go(prev.id);
      else if ((e.key === "ArrowRight" || e.key === "j") && next) p.go(next.id);
      else if (e.key === "Escape" && !document.querySelector(":popover-open")) p.back();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prev, next, p.go, p.back]);

  if (!p.row) {
    return (
      <div className="record">
        <p className="empty">{p.rows.length ? "这一行已经不在了。" : "没有符合条件的行。"}</p>
      </div>
    );
  }

  const row = p.row;
  const hidden = new Set(p.settings.hidden);
  const shown = p.columns.map((_, i) => i).filter((i) => !hidden.has(p.columns[i]!));
  const rest = p.columns.map((_, i) => i).filter((i) => hidden.has(p.columns[i]!));

  const field = (c: number, first: boolean) => {
    const id = `f-${row.id}-${c}`;
    const pend = p.pending.get(`${row.id}:${c}`);
    return (
      <div className="field" key={`${row.id}:${c}`}>
        <label htmlFor={id}>{p.columns[c]}</label>
        <FieldEditor
          id={id}
          className={pend !== undefined ? "field-input saving" : "field-input"}
          value={pend ?? row.fields[c] ?? ""}
          readOnly={p.readOnly}
          autoFocus={first && p.focusFirst}
          onCommit={(v) => p.setCell(row.id, c, v)}
        />
      </div>
    );
  };

  return (
    <div className="record">
      <div className="record-body">
        {shown.map((c, k) => field(c, k === 0))}
        {rest.length > 0 && (
          <details className="more-fields">
            <summary>表格里隐藏的 {rest.length} 个字段</summary>
            {rest.map((c) => field(c, false))}
          </details>
        )}
      </div>
      <nav className="record-nav" aria-label="翻页">
        <button type="button" onClick={p.back}>
          ← {p.backLabel}
        </button>
        <button type="button" disabled={!prev} onClick={() => prev && p.go(prev.id)}>
          上一条
        </button>
        <span className="pos">{idx >= 0 ? `${idx + 1} / ${p.rows.length}` : `不在当前筛选里`}</span>
        <button type="button" disabled={!next} onClick={() => next && p.go(next.id)}>
          下一条
        </button>
        {!p.readOnly && (
          <button
            type="button"
            className="danger"
            onClick={() => p.remove(row.id, (next ?? prev)?.id ?? null)}
          >
            删除
          </button>
        )}
      </nav>
    </div>
  );
}
