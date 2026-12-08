// 卡片视图：标题、正文和几个字段；点卡片打开这一条
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Row } from "./conn";
import type { CardSpec } from "./view";

export function recordHref(rowId: number, from: string) {
  return `?view=record&row=${rowId}&from=${from}`;
}

interface CardProps {
  row: Row;
  columns: string[];
  spec: CardSpec;
  pending: Map<string, string>;
  from: string;
  clamp: number;
  open: (rowId: number) => void;
  /** 拖动等时候不当作点击 */
  blockClick?: () => boolean;
  children?: ReactNode;
}

export function Card({ row, columns, spec, pending, from, clamp, open, blockClick, children }: CardProps) {
  const val = (c: number) => pending.get(`${row.id}:${c}`) ?? row.fields[c] ?? "";
  const title = val(spec.title).trim();
  const body = spec.body >= 0 ? val(spec.body) : "";
  return (
    <article className="card">
      <h3>
        <a
          className="card-link"
          href={recordHref(row.id, from)}
          draggable={false}
          onClick={(e) => {
            if (blockClick?.()) return e.preventDefault();
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault();
            open(row.id);
          }}
        >
          {title || <span className="muted">（无标题）</span>}
        </a>
      </h3>
      {body && (
        <p className="card-body" style={{ WebkitLineClamp: clamp, lineClamp: clamp } as object}>
          {body}
        </p>
      )}
      {spec.fields.length > 0 && (
        <dl className="card-meta">
          {spec.fields.map((c) => {
            const v = val(c);
            return v ? (
              <div key={c}>
                <dt>{columns[c]}</dt>
                <dd>{v}</dd>
              </div>
            ) : null;
          })}
        </dl>
      )}
      {children}
    </article>
  );
}

const MIN = 260;
const GAP = 12;
const PAD = 16;

interface Props {
  columns: string[];
  rows: Row[];
  spec: CardSpec;
  pending: Map<string, string>;
  open: (rowId: number) => void;
  scrollToRow: number | null;
}

export function Cards(p: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = scrollRef.current!;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const perRow = Math.max(1, Math.floor((width - PAD * 2 + GAP) / (MIN + GAP)));
  const lines = Math.ceil(p.rows.length / perRow);
  const rowsRef = useRef(p.rows);
  rowsRef.current = p.rows;

  const v = useVirtualizer({
    count: width ? lines : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 160,
    overscan: 3,
    paddingStart: PAD,
    paddingEnd: PAD,
    gap: GAP,
    // 每行几张卡一变，行高全部重新量
    getItemKey: (i) => `${perRow}:${rowsRef.current[i * perRow]?.id ?? i}`,
  });

  useEffect(() => {
    if (p.scrollToRow === null || !width) return;
    const i = p.rows.findIndex((r) => r.id === p.scrollToRow);
    if (i >= 0) v.scrollToIndex(Math.floor(i / perRow), { align: "center" });
  }, [p.scrollToRow, width > 0]);

  return (
    <div className="cards-scroll" ref={scrollRef}>
      <div style={{ height: v.getTotalSize(), position: "relative" }}>
        {v.getVirtualItems().map((it) => (
          <div
            key={it.key}
            data-index={it.index}
            ref={v.measureElement}
            className="card-line"
            style={{
              transform: `translateY(${it.start}px)`,
              gridTemplateColumns: `repeat(${perRow}, minmax(0, 1fr))`,
              gap: GAP,
              paddingInline: PAD,
            }}
          >
            {p.rows.slice(it.index * perRow, (it.index + 1) * perRow).map((r) => (
              <Card key={r.id} row={r} columns={p.columns} spec={p.spec} pending={p.pending} from="cards" clamp={8} open={p.open} />
            ))}
          </div>
        ))}
      </div>
      {p.rows.length === 0 && <p className="empty">没有符合条件的行</p>}
    </div>
  );
}
