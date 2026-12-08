// 和后台的连接：收快照和改动，发改动，记撤销
import type { Applied, ClientMsg, Meta, Op, ServerMsg, Settings } from "../src/protocol";
import { defaultSettings } from "../src/protocol";

export interface Row {
  id: number;
  fields: string[];
}

export interface Notice {
  id: number;
  text: string;
  level: "info" | "error";
}

export interface State {
  status: "connecting" | "open" | "closed";
  fatal: string | null;
  gen: string;
  meta: Meta | null;
  columns: string[];
  rows: Row[];
  settings: Settings;
  /** 已发出、还没回音的单元格改动：`${rowId}:${col}` → 值 */
  pending: Map<string, string>;
  saving: number;
  canUndo: boolean;
  notices: Notice[];
}

type Waiter = { resolve: (a: Applied) => void; reject: (m: string) => void; undo: boolean; key?: string };

export class Conn {
  state: State = {
    status: "connecting", fatal: null, gen: "", meta: null, columns: [], rows: [],
    settings: defaultSettings, pending: new Map(), saving: 0, canUndo: false, notices: [],
  };
  private ws: WebSocket | null = null;
  private clientId = "";
  private inflight = new Map<string, Waiter>();
  private undoStack: Applied[] = [];
  private listeners = new Set<() => void>();
  private index: Map<number, number> | null = null;
  private retry = 0;
  private noticeSeq = 0;

  constructor(private fileId: string) {
    this.connect();
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getState = () => this.state;

  private set(patch: Partial<State>) {
    this.state = { ...this.state, ...patch };
    if (patch.rows) this.index = null;
    for (const fn of this.listeners) fn();
  }

  rowIndex(id: number): number {
    if (!this.index) {
      this.index = new Map();
      this.state.rows.forEach((r, i) => this.index!.set(r.id, i));
    }
    return this.index.get(id) ?? -1;
  }

  private connect() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws/${this.fileId}`);
    this.ws = ws;
    this.set({ status: "connecting" });
    ws.onopen = () => {
      this.retry = 0;
    };
    ws.onmessage = (e) => this.receive(JSON.parse(e.data) as ServerMsg);
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      // 没回音的改动不知道写没写进去，等重连后的快照为准
      for (const w of this.inflight.values()) w.reject("连接断开，这次改动可能没写入");
      this.inflight.clear();
      this.set({ status: "closed", pending: new Map(), saving: 0 });
      if (this.state.fatal) return;
      const delay = Math.min(10_000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
    };
  }

  private receive(msg: ServerMsg) {
    switch (msg.type) {
      case "hello":
        this.clientId = msg.clientId;
        return;
      case "snapshot": {
        const newGen = msg.gen !== this.state.gen;
        if (newGen) this.undoStack = [];
        this.set({
          status: "open",
          gen: msg.gen,
          meta: msg.meta,
          columns: msg.columns,
          rows: msg.rows.map(([id, fields]) => ({ id, fields })),
          settings: msg.settings,
          canUndo: this.undoStack.length > 0,
          ...(newGen ? { pending: new Map() } : {}),
        });
        if (msg.notice) this.notify(msg.notice, "info");
        return;
      }
      case "op": {
        if (msg.gen !== this.state.gen) return;
        this.applyLocal(msg.op);
        const w = msg.from === this.clientId && msg.opId ? this.inflight.get(msg.opId) : undefined;
        if (w) {
          this.inflight.delete(msg.opId!);
          if (!w.undo && !(msg.op.type === "set" && msg.op.prev === msg.op.value)) this.undoStack.push(msg.op);
          this.settle(w);
          w.resolve(msg.op);
        }
        return;
      }
      case "reject": {
        const w = this.inflight.get(msg.opId);
        this.inflight.delete(msg.opId);
        this.notify(msg.message, "error");
        if (w) {
          this.settle(w);
          w.reject(msg.message);
        }
        return;
      }
      case "settings":
        this.set({ settings: msg.settings });
        return;
      case "meta":
        this.set({ meta: msg.meta });
        return;
      case "error":
        this.set({ fatal: msg.message });
        return;
    }
  }

  private settle(w: Waiter) {
    const pending = new Map(this.state.pending);
    if (w.key) pending.delete(w.key);
    this.set({ pending, saving: this.inflight.size, canUndo: this.undoStack.length > 0 });
  }

  private applyLocal(a: Applied) {
    const rows = this.state.rows.slice();
    const at = (afterId: number | null) => (afterId === null ? 0 : this.rowIndex(afterId) + 1);
    switch (a.type) {
      case "set": {
        const i = this.rowIndex(a.rowId);
        if (i < 0) return;
        const fields = rows[i]!.fields.slice();
        while (fields.length <= a.col) fields.push("");
        fields[a.col] = a.value;
        rows[i] = { id: a.rowId, fields };
        break;
      }
      case "insert":
      case "restore": {
        const i = at(a.afterId);
        rows.splice(i < 0 ? rows.length : i, 0, { id: a.rowId, fields: a.fields });
        break;
      }
      case "delete": {
        const i = this.rowIndex(a.rowId);
        if (i < 0) return;
        rows.splice(i, 1);
        break;
      }
    }
    this.set({ rows });
  }

  send(op: Op, undo = false): Promise<Applied> {
    return new Promise((resolve, reject) => {
      if (this.state.meta?.readOnly) {
        this.notify(this.state.meta.readOnly, "error");
        return reject(this.state.meta.readOnly);
      }
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        this.notify("连接断开了，这次改动没写入", "error");
        return reject("closed");
      }
      const opId = Math.random().toString(36).slice(2, 10);
      const key = op.type === "set" ? `${op.rowId}:${op.col}` : undefined;
      this.inflight.set(opId, { resolve, reject, undo, key });
      const msg: ClientMsg = { type: "op", gen: this.state.gen, op, opId };
      this.ws.send(JSON.stringify(msg));
      const pending = key ? new Map(this.state.pending).set(key, (op as { value: string }).value) : this.state.pending;
      this.set({ pending, saving: this.inflight.size });
    });
  }

  setCell(rowId: number, col: number, value: string) {
    return this.send({ type: "set", rowId, col, value }).catch(() => {});
  }

  undo() {
    const a = this.undoStack.pop();
    this.set({ canUndo: this.undoStack.length > 0 });
    if (!a) return;
    const inverse: Op =
      a.type === "set" ? { type: "set", rowId: a.rowId, col: a.col, value: a.prev }
      : a.type === "delete" ? { type: "restore", rowId: a.rowId, afterId: a.afterId }
      : { type: "delete", rowId: a.rowId };
    this.send(inverse, true).then(
      () => this.notify(undoLabel(a), "info"),
      () => {},
    );
    return a;
  }

  updateSettings(patch: Partial<Settings>) {
    const settings = { ...this.state.settings, ...patch };
    this.set({ settings });
    if (this.ws?.readyState === WebSocket.OPEN) {
      const msg: ClientMsg = { type: "settings", patch };
      this.ws.send(JSON.stringify(msg));
    }
  }

  notify(text: string, level: Notice["level"]) {
    const id = ++this.noticeSeq;
    this.set({ notices: [...this.state.notices, { id, text, level }].slice(-4) });
    setTimeout(() => this.dismiss(id), level === "error" ? 8000 : 3500);
  }

  dismiss(id: number) {
    this.set({ notices: this.state.notices.filter((n) => n.id !== id) });
  }
}

function undoLabel(a: Applied): string {
  return a.type === "set" ? "已撤销修改" : a.type === "delete" ? "已恢复删掉的行" : "已撤销新增的行";
}
