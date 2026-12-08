import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Settings } from "../src/protocol";
import { Board } from "./Board";
import { Cards } from "./Cards";
import { Conn } from "./conn";
import { EditDialog } from "./EditDialog";
import { Panel } from "./Menu";
import { RecordView } from "./Record";
import { Table, type TableActions } from "./Table";
import {
  boardGroup, cardSpec, columnStats, guessWidths, tableColumns, viewRows, type CardSpec, type Filter,
} from "./view";

const fileId = location.pathname.split("/")[2] ?? "";
const conn = new Conn(fileId);

type View = "table" | "record" | "cards" | "board";
const VIEWS: { id: View; label: string }[] = [
  { id: "table", label: "表格" },
  { id: "record", label: "单条" },
  { id: "cards", label: "卡片" },
  { id: "board", label: "看板" },
];
type ListView = Exclude<View, "record">;

interface Route {
  view: View;
  /** 行 id；重新载入后 id 会变 */
  row: number | null;
  /** 这一行在文件里的位置；id 找不到时（文件重新载入、后台重启）按位置找回 */
  index?: number | null;
  /** 单条记录从哪个视图打开，返回时回到那里 */
  from?: ListView;
}

const isView = (v: string | null): v is View => VIEWS.some((x) => x.id === v);

function readRoute(): Route {
  const q = new URLSearchParams(location.search);
  const row = Number(q.get("row"));
  const index = Number(q.get("i"));
  const view = q.get("view");
  const from = q.get("from");
  return {
    view: isView(view) ? view : "table",
    row: Number.isFinite(row) && row > 0 ? row : null,
    index: q.has("i") && Number.isInteger(index) && index >= 0 ? index : null,
    from: isView(from) && from !== "record" ? from : undefined,
  };
}

function isTyping(t: EventTarget | null) {
  return t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
}

export function App() {
  const state = useSyncExternalStore(conn.subscribe, conn.getState);
  const [route, setRoute] = useState<Route>(readRoute);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [filters, setFilters] = useState<Filter[]>([]);
  const [fresh, setFresh] = useState<number | null>(null);
  const [scrollTo, setScrollTo] = useState<number | null>(null);
  const [touchEdit, setTouchEdit] = useState<{ rowId: number; col: number } | null>(null);
  const filterInputs = useRef(new Map<number, HTMLInputElement>());
  const readOnly = !!state.meta?.readOnly;

  const navigate = useCallback((r: Route, push: boolean) => {
    if (r.row !== null && r.index === undefined) {
      const i = conn.rowIndex(r.row);
      r = { ...r, index: i >= 0 ? i : null };
    }
    const q = new URLSearchParams();
    if (r.view !== "table") q.set("view", r.view);
    if (r.view === "record") {
      if (r.row !== null) q.set("row", String(r.row));
      if (r.index != null) q.set("i", String(r.index));
      if (r.from && r.from !== "table") q.set("from", r.from);
    }
    const url = location.pathname + (q.size ? "?" + q : "");
    if (push) history.pushState(null, "", url);
    else history.replaceState(null, "", url);
    setRoute(r);
  }, []);

  useEffect(() => {
    const onPop = () => {
      const r = readRoute();
      if (r.view !== "record" && route.view === "record") setScrollTo(route.row);
      setRoute(r);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [route]);

  useEffect(() => {
    if (state.meta) document.title = state.meta.name + " · csvv";
  }, [state.meta?.name]);

  // ⌘/Ctrl+Z 撤销（不在输入框里时）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z" && !isTyping(e.target)) {
        e.preventDefault();
        conn.undo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const rows = useMemo(
    () => viewRows(state.rows, state.columns, state.settings.sort, deferredQuery, filters),
    [state.rows, state.columns, state.settings.sort, deferredQuery, filters],
  );
  const { cols, pinnedCount } = useMemo(
    () => tableColumns(state.columns, state.settings),
    [state.columns, state.settings.hidden, state.settings.pinned],
  );
  // 列宽、列的情况只在拿到新快照时算一次
  const guessed = useMemo(() => guessWidths(state.columns, state.rows), [state.columns, state.gen]);
  const stats = useMemo(() => columnStats(state.columns, state.rows), [state.columns, state.gen]);
  const spec = useMemo(() => cardSpec(state.columns, state.settings, stats), [state.columns, state.settings.card, stats]);
  const group = useMemo(
    () => boardGroup(state.columns, state.settings, stats, spec),
    [state.columns, state.settings.board, stats, spec],
  );
  const widthOf = useCallback(
    (c: number) => state.settings.widths[state.columns[c]!] ?? guessed[c] ?? 160,
    [state.settings.widths, state.columns, guessed],
  );

  const addFilter = useCallback((col: number) => {
    setFilters((fs) => (fs.some((f) => f.col === col) ? fs : [...fs, { col, text: "" }]));
    requestAnimationFrame(() => filterInputs.current.get(col)?.focus());
  }, []);

  const settingsRef = useRef(state.settings);
  settingsRef.current = state.settings;
  const actions: TableActions = useMemo(
    () => ({
      setCell: (rowId, col, value) => conn.setCell(rowId, col, value),
      editTouch: (rowId, col) => setTouchEdit({ rowId, col }),
      openRecord: (rowId) => navigate({ view: "record", row: rowId, from: "table" }, true),
      sort: (col, dir) => conn.updateSettings({ sort: dir ? { col, dir } : null }),
      togglePin: (col) => {
        const pinned = settingsRef.current.pinned;
        conn.updateSettings({ pinned: pinned.includes(col) ? pinned.filter((c) => c !== col) : [...pinned, col] });
      },
      hide: (col) => conn.updateSettings({ hidden: [...settingsRef.current.hidden, col] }),
      filter: addFilter,
      setWidth: (col, width) => conn.updateSettings({ widths: { ...settingsRef.current.widths, [col]: width } }),
    }),
    [navigate, addFilter],
  );

  const listView: ListView = route.view === "record" ? (route.from ?? "table") : route.view;
  const openFrom = useCallback(
    (from: ListView) => (rowId: number) => navigate({ view: "record", row: rowId, from }, true),
    [navigate],
  );

  /** 新建一行，打开它；fields 给分组列等预填的值 */
  const addRow = (fields?: string[]) => {
    const last = state.rows.at(-1)?.id ?? null;
    conn.send({ type: "insert", afterId: last, fields }).then(
      (a) => {
        setFresh(a.rowId);
        navigate({ view: "record", row: a.rowId, from: listView }, true);
      },
      () => {},
    );
  };

  let recordRow: (typeof state.rows)[number] | null = null;
  if (route.view === "record") {
    if (route.row === null) recordRow = rows[0] ?? null;
    else {
      const i = conn.rowIndex(route.row);
      recordRow =
        i >= 0 ? state.rows[i]!
        : route.index != null && state.rows.length ? state.rows[Math.min(route.index, state.rows.length - 1)]!
        : null;
    }
  }
  // 按位置找回的行，把地址栏换成新的 id
  useEffect(() => {
    if (route.view === "record" && recordRow && recordRow.id !== route.row) {
      navigate({ ...route, row: recordRow.id, index: undefined }, false);
    }
  }, [route, recordRow?.id]);

  if (state.fatal) {
    return (
      <main className="fatal">
        <p>{state.fatal}</p>
      </main>
    );
  }
  if (!state.meta) {
    return (
      <main className="fatal">
        <p>{state.status === "closed" ? "连不上后台，正在重试…" : "正在载入…"}</p>
      </main>
    );
  }

  const hidden = new Set(state.settings.hidden);
  const pinned = new Set(state.settings.pinned);
  const status =
    state.status === "closed" ? "连接断开，正在重连…"
    : state.status === "connecting" ? "连接中…"
    : state.saving ? "保存中…"
    : "已保存";
  const cardish = listView === "cards" || listView === "board";

  const switchTo = (v: View) => {
    if (v === route.view) return;
    if (v === "record") return navigate({ view: "record", row: rows[0]?.id ?? null, from: listView }, true);
    if (route.view === "record") setScrollTo(route.row);
    navigate({ view: v, row: null }, true);
  };

  const touchRow = touchEdit ? state.rows[conn.rowIndex(touchEdit.rowId)] : undefined;

  return (
    <div className="app">
      <header className="toolbar">
        <div className="title">
          <h1 title={state.meta.dir + "/" + state.meta.name}>{state.meta.name}</h1>
          <span className="sub">
            {rows.length === state.rows.length ? `${state.rows.length} 行` : `${rows.length} / ${state.rows.length} 行`}
            {" · "}
            {state.meta.encoding} · {state.meta.delimiter}
          </span>
        </div>
        <div className="seg" role="group" aria-label="视图">
          {VIEWS.map((v) => (
            <button key={v.id} type="button" aria-pressed={route.view === v.id} onClick={() => switchTo(v.id)}>
              {v.label}
            </button>
          ))}
        </div>
        <input
          type="search"
          className="search"
          placeholder="搜索"
          aria-label="搜索"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {cardish ? (
          <Panel trigger="设置" label={listView === "board" ? "看板设置" : "卡片设置"} triggerClass="btn">
            <CardSettings
              columns={state.columns}
              settings={state.settings}
              spec={spec}
              group={listView === "board" ? group : null}
            />
          </Panel>
        ) : (
          <>
            <Panel trigger="列" label="显示哪些列" triggerClass="btn">
              <div className="col-list">
                <div className="col-list-head">
                  <span>显示 / 固定</span>
                  <button type="button" className="link" onClick={() => conn.updateSettings({ hidden: [] })}>
                    全部显示
                  </button>
                </div>
                {state.columns.map((name) => (
                  <div className="col-item" key={name}>
                    <label>
                      <input
                        type="checkbox"
                        checked={!hidden.has(name)}
                        onChange={(e) =>
                          conn.updateSettings({
                            hidden: e.target.checked
                              ? state.settings.hidden.filter((h) => h !== name)
                              : [...state.settings.hidden, name],
                          })
                        }
                      />
                      <span>{name}</span>
                    </label>
                    <button
                      type="button"
                      className={pinned.has(name) ? "pin-toggle on" : "pin-toggle"}
                      aria-pressed={pinned.has(name)}
                      onClick={() => actions.togglePin(name)}
                    >
                      {pinned.has(name) ? "已固定" : "固定"}
                    </button>
                  </div>
                ))}
              </div>
            </Panel>
            <button
              type="button"
              className="btn"
              aria-pressed={state.settings.wrap}
              onClick={() => conn.updateSettings({ wrap: !state.settings.wrap })}
            >
              换行
            </button>
          </>
        )}
        {!readOnly && (
          <button type="button" className="btn" aria-label="新行" onClick={() => addRow()}>
            ＋<span className="lbl"> 新行</span>
          </button>
        )}
        <button
          type="button"
          className="btn"
          aria-label="撤销"
          disabled={!state.canUndo}
          onClick={() => conn.undo()}
          title="撤销（⌘/Ctrl+Z）"
        >
          <span className="icon" aria-hidden="true">↶</span>
          <span className="lbl">撤销</span>
        </button>
        <span className={state.status === "open" && !state.saving ? "status" : "status warn"} role="status">
          {status}
        </span>
      </header>

      {readOnly && <div className="banner">只能看，不能改：{state.meta.readOnly}</div>}

      {filters.length > 0 && (
        <div className="filters">
          {filters.map((f) => (
            <span className="chip" key={f.col}>
              <label htmlFor={`flt-${f.col}`}>{state.columns[f.col]} 包含</label>
              <input
                id={`flt-${f.col}`}
                ref={(el) => {
                  if (el) filterInputs.current.set(f.col, el);
                  else filterInputs.current.delete(f.col);
                }}
                value={f.text}
                onChange={(e) =>
                  setFilters((fs) => fs.map((x) => (x.col === f.col ? { ...x, text: e.target.value } : x)))
                }
              />
              <button
                type="button"
                aria-label="去掉这个筛选"
                onClick={() => setFilters((fs) => fs.filter((x) => x.col !== f.col))}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      {state.columns.length === 0 ? (
        <p className="empty">空文件，没有表头。</p>
      ) : route.view === "table" ? (
        <Table
          columns={state.columns}
          rows={rows}
          cols={cols}
          pinnedCount={pinnedCount}
          widthOf={widthOf}
          settings={state.settings}
          pending={state.pending}
          readOnly={readOnly}
          actions={actions}
          scrollToRow={scrollTo}
        />
      ) : route.view === "cards" ? (
        <Cards
          columns={state.columns}
          rows={rows}
          spec={spec}
          pending={state.pending}
          open={openFrom("cards")}
          scrollToRow={scrollTo}
        />
      ) : route.view === "board" ? (
        <Board
          columns={state.columns}
          allRows={state.rows}
          rows={rows}
          spec={spec}
          group={group}
          gen={state.gen}
          pending={state.pending}
          readOnly={readOnly}
          open={openFrom("board")}
          move={(rowId, value) => conn.setCell(rowId, group, value)}
          add={(value) => {
            const fields = state.columns.map(() => "");
            fields[group] = value;
            addRow(fields);
          }}
          exists={(rowId) => conn.rowIndex(rowId) >= 0}
          scrollToRow={scrollTo}
        />
      ) : (
        <RecordView
          columns={state.columns}
          rows={rows}
          row={recordRow}
          settings={state.settings}
          pending={state.pending}
          readOnly={readOnly}
          focusFirst={recordRow?.id === fresh}
          backLabel={VIEWS.find((v) => v.id === listView)!.label}
          go={(id) => navigate({ view: "record", row: id, from: route.from }, false)}
          back={() => {
            setScrollTo(recordRow?.id ?? null);
            navigate({ view: listView, row: null }, true);
          }}
          setCell={(rowId, col, value) => conn.setCell(rowId, col, value)}
          remove={(rowId, nextId) =>
            conn.send({ type: "delete", rowId }).then(
              () => {
                conn.notify("已删除这一行，可以撤销", "info");
                navigate({ view: "record", row: nextId, from: route.from }, false);
              },
              () => {},
            )
          }
        />
      )}

      {touchEdit && touchRow && (
        <EditDialog
          key={`${touchEdit.rowId}:${touchEdit.col}`}
          column={state.columns[touchEdit.col]!}
          value={state.pending.get(`${touchEdit.rowId}:${touchEdit.col}`) ?? touchRow.fields[touchEdit.col] ?? ""}
          readOnly={readOnly}
          onSave={(v) => conn.setCell(touchEdit.rowId, touchEdit.col, v)}
          onOpenRecord={() => navigate({ view: "record", row: touchEdit.rowId, from: "table" }, true)}
          onClose={() => setTouchEdit(null)}
        />
      )}

      <div className="toasts" aria-live="polite">
        {state.notices.map((n) => (
          <div key={n.id} className={"toast " + n.level} onClick={() => conn.dismiss(n.id)}>
            {n.text}
          </div>
        ))}
      </div>
    </div>
  );
}

function CardSettings(p: { columns: string[]; settings: Settings; spec: CardSpec; group: number | null }) {
  const card = p.settings.card;
  const setCard = (patch: Partial<Settings["card"]>) => conn.updateSettings({ card: { ...card, ...patch } });
  const fields = new Set(p.spec.fields);
  return (
    <div className="card-settings">
      {p.group !== null && (
        <label>
          <span>按这一列分组</span>
          <select
            value={p.group >= 0 ? p.columns[p.group] : ""}
            onChange={(e) => conn.updateSettings({ board: { group: e.target.value || null } })}
          >
            {p.group < 0 && <option value="">（选一列）</option>}
            {p.columns.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        <span>标题</span>
        <select value={p.columns[p.spec.title]} onChange={(e) => setCard({ title: e.target.value })}>
          {p.columns.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>正文</span>
        <select
          value={p.spec.body >= 0 ? p.columns[p.spec.body] : ""}
          onChange={(e) => setCard({ body: e.target.value })}
        >
          <option value="">不显示</option>
          {p.columns.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </label>
      <fieldset>
        <legend>卡片上还显示</legend>
        {p.columns.map((c, i) =>
          i === p.spec.title || i === p.spec.body ? null : (
            <label key={c} className="check">
              <input
                type="checkbox"
                checked={fields.has(i)}
                onChange={(e) =>
                  setCard({
                    fields: e.target.checked
                      ? [...p.spec.fields.map((f) => p.columns[f]!), c]
                      : p.spec.fields.map((f) => p.columns[f]!).filter((x) => x !== c),
                  })
                }
              />
              <span>{c}</span>
            </label>
          ),
        )}
      </fieldset>
      <button type="button" className="link" onClick={() => setCard({ title: null, body: null, fields: [] })}>
        恢复自动选择
      </button>
    </div>
  );
}
