// 看板视图：按一列分组；把卡片拖到别的分组，就是改这一列的值
import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Row } from "./conn";
import { Card } from "./Cards";
import { Menu } from "./Menu";
import { lanes as makeLanes, type CardSpec, type Lane } from "./view";

interface Props {
  columns: string[];
  allRows: Row[];
  rows: Row[];
  spec: CardSpec;
  group: number;
  gen: string;
  pending: Map<string, string>;
  readOnly: boolean;
  open: (rowId: number) => void;
  move: (rowId: number, value: string) => void;
  add: (value: string) => void;
  exists: (rowId: number) => boolean;
  scrollToRow: number | null;
}

const laneLabel = (v: string) => (v === "" ? "（空）" : v);

interface Drag {
  rowId: number;
  from: string;
  title: string;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  started: boolean;
  over: number | null;
}

export function Board(p: Props) {
  const boardRef = useRef<HTMLDivElement>(null);
  const valueOf = (r: Row) => p.pending.get(`${r.id}:${p.group}`) ?? r.fields[p.group] ?? "";
  // 记住道的顺序：改了某张卡的分组，道不跟着换位置
  const orderRef = useRef<{ group: number; order: string[] }>({ group: -1, order: [] });
  const { lanes, more } = useMemo(() => {
    const prev = orderRef.current.group === p.group ? orderRef.current.order : [];
    const res = makeLanes(p.allRows, p.rows, valueOf, prev);
    orderRef.current = { group: p.group, order: res.order };
    return res;
  }, [p.allRows, p.rows, p.pending, p.group]);
  const lanesRef = useRef(lanes);
  lanesRef.current = lanes;

  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const justDropped = useRef(false);
  const stopRef = useRef<() => void>(() => {});

  const update = (d: Drag | null) => {
    dragRef.current = d;
    setDrag(d);
  };

  const laneAt = (x: number, y: number): number | null => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-lane]");
    return el ? Number(el.dataset.lane) : null;
  };

  const begin = (e: RPointerEvent, row: Row, viaHandle: boolean) => {
    if (p.readOnly || e.button !== 0 || dragRef.current) return;
    // 触屏只能按住把手拖，免得和上下滑动冲突
    if (!viaHandle && e.pointerType !== "mouse") return;
    if (!viaHandle && (e.target as Element).closest("button")) return;
    if (viaHandle) e.preventDefault();
    const d: Drag = {
      rowId: row.id,
      from: valueOf(row),
      title: (p.pending.get(`${row.id}:${p.spec.title}`) ?? row.fields[p.spec.title] ?? "").trim() || "（无标题）",
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      x: e.clientX,
      y: e.clientY,
      started: viaHandle,
      over: null,
    };
    dragRef.current = d;
    if (viaHandle) update({ ...d, over: laneAt(e.clientX, e.clientY) });

    let raf = 0;
    const tick = () => {
      const cur = dragRef.current;
      const board = boardRef.current;
      if (cur?.started && board) {
        // 指针靠近左右边缘时横向滚动
        const r = board.getBoundingClientRect();
        const edge = Math.min(80, r.width / 4);
        const dx = cur.x < r.left + edge ? -(r.left + edge - cur.x) : cur.x > r.right - edge ? cur.x - (r.right - edge) : 0;
        if (dx) {
          board.scrollLeft += Math.max(-12, Math.min(12, dx / 4));
          const over = laneAt(cur.x, cur.y);
          if (over !== cur.over) update({ ...cur, over });
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    const move = (ev: PointerEvent) => {
      const cur = dragRef.current;
      if (!cur || ev.pointerId !== cur.pointerId) return;
      if (!cur.started && Math.hypot(ev.clientX - cur.startX, ev.clientY - cur.startY) < 5) return;
      ev.preventDefault();
      update({ ...cur, started: true, x: ev.clientX, y: ev.clientY, over: laneAt(ev.clientX, ev.clientY) });
    };
    const finish = (drop: boolean) => {
      const cur = dragRef.current;
      stop();
      if (!cur?.started) return;
      justDropped.current = true;
      setTimeout(() => (justDropped.current = false), 0);
      if (!drop || cur.over === null || !p.exists(cur.rowId)) return;
      const lane = lanesRef.current[cur.over];
      if (lane && lane.value !== cur.from) p.move(cur.rowId, lane.value);
    };
    const up = (ev: PointerEvent) => ev.pointerId === dragRef.current?.pointerId && finish(true);
    const cancel = (ev: PointerEvent) => ev.pointerId === dragRef.current?.pointerId && finish(false);
    const key = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        finish(false);
      }
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      update(null);
    };
    stopRef.current = stop;
    // 卡片在虚拟列表里可能被卸载，事件挂在 window 上
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
  };

  // 文件重新载入时取消拖动
  useEffect(() => () => stopRef.current(), []);
  useEffect(() => {
    if (dragRef.current) stopRef.current();
  }, [p.gen]);

  if (p.group < 0) {
    return <p className="empty">没有适合分组的列。在「设置」里选一列。</p>;
  }

  return (
    <div className={drag?.started ? "board dragging" : "board"} ref={boardRef}>
      {lanes.map((lane, i) => (
        <LaneView
          key={lane.value}
          index={i}
          lane={lane}
          lanes={lanes}
          over={drag?.started ? drag.over === i && lane.value !== drag.from : false}
          draggingId={drag?.started ? drag.rowId : null}
          {...p}
          begin={begin}
          blockClick={() => justDropped.current}
        />
      ))}
      {more > 0 && (
        <p className="board-note">
          这一列的不同值太多，只显示了前 {lanes.length - 1} 组，另有 {more} 组没显示。
        </p>
      )}
      {drag?.started && (
        <div className="drag-ghost" style={{ left: drag.x, top: drag.y }} aria-hidden="true">
          {drag.title}
        </div>
      )}
    </div>
  );
}

interface LaneProps extends Props {
  index: number;
  lane: Lane;
  lanes: Lane[];
  over: boolean;
  draggingId: number | null;
  begin: (e: RPointerEvent, row: Row, viaHandle: boolean) => void;
  blockClick: () => boolean;
}

function LaneView(p: LaneProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const rowsRef = useRef(p.lane.rows);
  rowsRef.current = p.lane.rows;
  const v = useVirtualizer({
    count: p.lane.rows.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => 96,
    overscan: 4,
    gap: 8,
    paddingStart: 8,
    paddingEnd: 8,
    getItemKey: (i) => rowsRef.current[i]?.id ?? i,
  });

  useEffect(() => {
    if (p.scrollToRow === null) return;
    const i = p.lane.rows.findIndex((r) => r.id === p.scrollToRow);
    if (i < 0) return;
    sectionRef.current?.scrollIntoView({ inline: "nearest", block: "nearest" });
    v.scrollToIndex(i, { align: "center" });
  }, [p.scrollToRow]);

  const headId = `lane-${p.index}`;
  return (
    <section className={p.over ? "lane over" : "lane"} data-lane={p.index} ref={sectionRef} aria-labelledby={headId}>
      <header className="lane-head">
        <h2 id={headId}>{laneLabel(p.lane.value)}</h2>
        <span className="count">{p.lane.rows.length}</span>
        {!p.readOnly && (
          <button
            type="button"
            className="lane-add"
            aria-label={`在「${laneLabel(p.lane.value)}」里新建`}
            onClick={() => p.add(p.lane.value)}
          >
            ＋
          </button>
        )}
      </header>
      <div className="lane-list" ref={listRef}>
        <div style={{ height: v.getTotalSize(), position: "relative" }}>
          {v.getVirtualItems().map((it) => {
            const row = p.lane.rows[it.index]!;
            return (
              <div
                key={it.key}
                data-index={it.index}
                ref={v.measureElement}
                className={p.draggingId === row.id ? "lane-item lifted" : "lane-item"}
                style={{ transform: `translateY(${it.start}px)` }}
                onPointerDown={(e) => p.begin(e, row, false)}
              >
                <Card
                  row={row}
                  columns={p.columns}
                  spec={p.spec}
                  pending={p.pending}
                  from="board"
                  clamp={3}
                  open={p.open}
                  blockClick={p.blockClick}
                >
                  {!p.readOnly && (
                    <div className="card-tools">
                      <span
                        className="drag-handle"
                        aria-hidden="true"
                        title="按住拖到别的分组"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          p.begin(e, row, true);
                        }}
                      >
                        ⠿
                      </span>
                      <Menu triggerClass="card-menu" trigger="⋯" triggerLabel="移到别的分组" lazy>
                        {(close) =>
                          p.lanes
                            .filter((l) => l.value !== p.lane.value)
                            .map((l) => (
                              <button
                                type="button"
                                key={l.value}
                                onClick={() => {
                                  close();
                                  p.move(row.id, l.value);
                                }}
                              >
                                移到「{laneLabel(l.value)}」
                              </button>
                            ))
                        }
                      </Menu>
                    </div>
                  )}
                </Card>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
