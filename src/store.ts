// 一个打开的文件：读入、写回、盯着磁盘上的变化、推给所有页面
import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, unlinkSync, watch,
  writeFileSync, type FSWatcher,
} from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import type { ServerWebSocket } from "bun";
import { delimiterLabel, EditError, Editor, label, parseDoc, toBytes, type Doc, type Op } from "./csv";
import { BACKUPS, KEEP_BACKUPS, REGISTRY, SETTINGS } from "./config";
import { cleanSettings, defaultSettings, type Meta, type ServerMsg, type Settings } from "./protocol";

export interface WsData {
  fileId: string;
  clientId: string;
}
type Socket = ServerWebSocket<WsData>;

const hash = (b: Uint8Array) => createHash("sha1").update(b).digest("hex");

export function fileId(path: string): string {
  return createHash("sha1").update(realpathSync(path)).digest("hex").slice(0, 12);
}

// ---- 登记过的文件：只有命令行登记的文件能从网页打开 ----

let registry: Record<string, string> | null = null;

function loadRegistry(): Record<string, string> {
  if (!registry) {
    try {
      registry = JSON.parse(readFileSync(REGISTRY, "utf8"));
    } catch {
      registry = {};
    }
  }
  return registry!;
}

export function register(path: string): string {
  const real = realpathSync(path);
  const id = fileId(real);
  const reg = loadRegistry();
  if (reg[id] !== real) {
    reg[id] = real;
    writeFileSync(REGISTRY, JSON.stringify(reg, null, 2));
  }
  return id;
}

export function registeredPath(id: string): string | undefined {
  return loadRegistry()[id];
}

// ---- 视图设置 ----

function loadSettings(id: string): Settings {
  try {
    return cleanSettings(JSON.parse(readFileSync(join(SETTINGS, id + ".json"), "utf8")));
  } catch {
    return { ...defaultSettings };
  }
}

function saveSettings(id: string, s: Settings) {
  mkdirSync(SETTINGS, { recursive: true });
  writeFileSync(join(SETTINGS, id + ".json"), JSON.stringify(s, null, 2));
}

// ---- 备份 ----

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function backup(id: string, path: string) {
  mkdirSync(BACKUPS, { recursive: true });
  const ext = extname(path);
  const base = basename(path, ext);
  copyFileSync(path, join(BACKUPS, `${base}.${id}.${stamp()}${ext}`));
  const mine = readdirSync(BACKUPS).filter((f) => f.includes(`.${id}.`)).sort();
  for (const old of mine.slice(0, Math.max(0, mine.length - KEEP_BACKUPS))) unlinkSync(join(BACKUPS, old));
}

// ---- 列名 ----

export function columnNames(header: string[], width: number): string[] {
  const seen = new Map<string, number>();
  const out: string[] = [];
  for (let i = 0; i < width; i++) {
    let name = (header[i] ?? "").trim() || `列 ${i + 1}`;
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    if (n > 1) name = `${name} (${n})`;
    out.push(name);
  }
  return out;
}

// ---- 打开的文件 ----

const MISSING = "文件不见了（被移走或删除），先不能改。";

export class OpenFile {
  readonly name: string;
  doc!: Doc;
  editor!: Editor;
  gen = "";
  settings: Settings;
  clients = new Set<Socket>();
  private known: { hash: string; mtimeMs: number; size: number } | null = null;
  private missing = false;
  private backedUp = false;
  private watcher?: FSWatcher;
  private poll?: ReturnType<typeof setInterval>;
  private debounce?: ReturnType<typeof setTimeout>;

  constructor(readonly id: string, readonly path: string) {
    this.name = basename(path);
    this.settings = loadSettings(id);
    this.load();
    this.startWatching();
  }

  private load() {
    const bytes = readFileSync(this.path);
    const st = statSync(this.path);
    this.doc = parseDoc(bytes, this.name);
    this.editor = new Editor(this.doc);
    this.known = { hash: hash(bytes), mtimeMs: st.mtimeMs, size: st.size };
    this.gen = randomUUID().slice(0, 8);
    this.missing = false;
  }

  private startWatching() {
    try {
      this.watcher = watch(dirname(this.path), (_ev, name) => {
        if (name !== this.name) return;
        clearTimeout(this.debounce);
        this.debounce = setTimeout(() => this.sync(), 150);
      });
    } catch (e) {
      console.error("watch failed", this.path, e);
    }
    // 有的同步盘不发通知，再隔一会儿看一次
    this.poll = setInterval(() => this.sync(), 2000);
  }

  close() {
    this.watcher?.close();
    clearInterval(this.poll);
    clearTimeout(this.debounce);
  }

  meta(): Meta {
    return {
      name: this.name,
      dir: dirname(this.path),
      encoding: label(this.doc.encoding),
      delimiter: delimiterLabel(this.doc.delimiter),
      eol: this.doc.eol === "\r\n" ? "CRLF" : this.doc.eol === "\r" ? "CR" : "LF",
      readOnly: this.missing ? MISSING : this.doc.readOnly,
    };
  }

  snapshot(notice?: string): ServerMsg {
    return {
      type: "snapshot",
      gen: this.gen,
      meta: this.meta(),
      columns: columnNames(this.doc.header?.fields ?? [], this.editor.width()),
      rows: this.doc.rows.map((r) => [r.id, r.fields]),
      settings: this.settings,
      notice,
    };
  }

  broadcast(msg: ServerMsg) {
    const text = JSON.stringify(msg);
    for (const c of this.clients) c.send(text);
  }

  private diskState(): "same" | "changed" | "missing" {
    let st;
    try {
      st = statSync(this.path);
    } catch {
      return "missing";
    }
    const k = this.known;
    if (k && st.mtimeMs === k.mtimeMs && st.size === k.size) return "same";
    const bytes = readFileSync(this.path);
    if (k && hash(bytes) === k.hash) {
      k.mtimeMs = st.mtimeMs;
      k.size = st.size;
      return "same";
    }
    return "changed";
  }

  /** 磁盘上的文件变了就重新载入 */
  sync() {
    let s;
    try {
      s = this.diskState();
    } catch (e) {
      console.error("sync failed", this.path, e);
      return;
    }
    if (s === "missing") {
      if (!this.missing) {
        this.missing = true;
        this.broadcast({ type: "meta", meta: this.meta() });
      }
      return;
    }
    if (s === "same") {
      if (this.missing) {
        this.missing = false;
        this.broadcast({ type: "meta", meta: this.meta() });
      }
      return;
    }
    this.reload("文件被别的程序改了，已重新载入。");
  }

  private reload(notice: string) {
    try {
      this.load();
    } catch (e) {
      this.missing = true;
      this.broadcast({ type: "meta", meta: this.meta() });
      console.error("reload failed", this.path, e);
      return;
    }
    this.broadcast(this.snapshot(notice));
  }

  apply(ws: Socket, gen: string, op: Op, opId: string) {
    const reject = (message: string) => ws.send(JSON.stringify({ type: "reject", opId, message } satisfies ServerMsg));
    if (gen !== this.gen) return reject("文件已经重新载入过，这次改动没写入，请再改一次。");
    const disk = this.diskState();
    if (disk === "missing") {
      this.sync();
      return reject(MISSING);
    }
    if (disk === "changed") {
      this.reload("文件被别的程序改了，已重新载入；你刚才的改动没写入，请再改一次。");
      return reject("文件被别的程序改了，刚才的改动没写入。");
    }
    let applied;
    try {
      applied = this.editor.apply(op);
    } catch (e) {
      if (e instanceof EditError) return reject(e.message);
      throw e;
    }
    const unchanged = applied.type === "set" && applied.prev === applied.value;
    if (!unchanged) {
      try {
        this.write();
      } catch (e) {
        this.reload(`写入失败（${(e as Error).message}），已按磁盘上的文件重新载入。`);
        return reject("写入失败，刚才的改动没写入。");
      }
    }
    this.broadcast({ type: "op", gen: this.gen, op: applied, opId, from: ws.data.clientId });
  }

  private write() {
    const bytes = toBytes(this.doc);
    if (!this.backedUp) {
      backup(this.id, this.path);
      this.backedUp = true;
    }
    // 就地写入：保留 Finder 标签、创建时间和 iCloud 里的同一个文件
    writeFileSync(this.path, bytes);
    const st = statSync(this.path);
    this.known = { hash: hash(bytes), mtimeMs: st.mtimeMs, size: st.size };
  }

  setSettings(s: unknown) {
    this.settings = cleanSettings(s);
    saveSettings(this.id, this.settings);
    this.broadcast({ type: "settings", settings: this.settings });
  }
}

// ---- 打开的文件表；没人看的文件过一会儿关掉 ----

const files = new Map<string, OpenFile>();
const idle = new Map<string, ReturnType<typeof setTimeout>>();

export function getFile(id: string): OpenFile | null {
  const existing = files.get(id);
  if (existing) return existing;
  const path = registeredPath(id);
  if (!path || !existsSync(path)) return null;
  const f = new OpenFile(id, path);
  files.set(id, f);
  scheduleIdle(f);
  return f;
}

export function scheduleIdle(f: OpenFile) {
  clearTimeout(idle.get(f.id));
  if (f.clients.size > 0) return;
  idle.set(
    f.id,
    setTimeout(() => {
      if (f.clients.size > 0) return;
      f.close();
      files.delete(f.id);
      idle.delete(f.id);
    }, 60_000),
  );
}
