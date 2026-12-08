// CSV 读写核心：解析时记下每条记录的原文，没改过的记录原样写回。
import iconv from "iconv-lite";

export type Encoding = "utf-8" | "utf-8-bom" | "gbk";

export interface Rec {
  id: number;
  fields: string[];
  /** 原文里这个字段有没有加引号 */
  quoted: boolean[];
  /** 原文（不含换行符）；改过之后为 null，写回时按原格式重写 */
  raw: string | null;
  /** 原文里跟在这条记录后面的换行符；原文最后一条没有换行时为 "" */
  term: string;
  /** 第一次修改前的原文和字段；改回原值时恢复原文 */
  orig?: { raw: string; fields: string[] };
}

export interface Doc {
  encoding: Encoding;
  delimiter: string;
  /** 新增记录用的换行符 */
  eol: string;
  /** 文件最后一条记录之后的内容（"" 或换行符） */
  finalTerm: string;
  header: Rec | null;
  rows: Rec[];
  /** 新字段默认加不加引号（按列多数） */
  colQuoted: boolean[];
  /** 不能安全写回时的原因；为 null 表示可以写 */
  readOnly: string | null;
}

const BOM = [0xef, 0xbb, 0xbf];

export function decode(bytes: Uint8Array): { text: string; encoding: Encoding } | { error: string } {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { error: "UTF-16 编码的文件，不支持" };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { error: "UTF-16 编码的文件，不支持" };
  const hasBom = BOM.every((b, i) => bytes[i] === b);
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(hasBom ? bytes.subarray(3) : bytes);
    return { text, encoding: hasBom ? "utf-8-bom" : "utf-8" };
  } catch {
    if (hasBom) return { error: "文件开头是 UTF-8 BOM，但内容不是有效的 UTF-8" };
    return { text: iconv.decode(Buffer.from(bytes), "gbk"), encoding: "gbk" };
  }
}

export function encode(text: string, encoding: Encoding): Uint8Array {
  if (encoding === "gbk") return new Uint8Array(iconv.encode(text, "gbk"));
  const body = new TextEncoder().encode(text);
  if (encoding === "utf-8") return body;
  const out = new Uint8Array(body.length + 3);
  out.set(BOM, 0);
  out.set(body, 3);
  return out;
}

/** 这个值能不能用文件的编码存下（GBK 存不了 emoji 等） */
export function representable(value: string, encoding: Encoding): boolean {
  if (encoding !== "gbk") return !/\p{Cs}/u.test(value);
  return iconv.decode(iconv.encode(value, "gbk"), "gbk") === value;
}

interface Parsed {
  start: number;
  end: number;
  term: string;
  fields: string[];
  quoted: boolean[];
}

export function parseRecords(text: string, delim: string, limit = Infinity): Parsed[] {
  const out: Parsed[] = [];
  const n = text.length;
  const D = delim.charCodeAt(0);
  const Q = 34, LF = 10, CR = 13;
  let i = 0;
  while (i < n && out.length < limit) {
    const start = i;
    const fields: string[] = [];
    const quoted: boolean[] = [];
    for (;;) {
      if (text.charCodeAt(i) === Q) {
        quoted.push(true);
        i++;
        let val = "";
        let seg = i;
        let closed = false;
        while (i < n) {
          if (text.charCodeAt(i) === Q) {
            if (text.charCodeAt(i + 1) === Q) {
              val += text.slice(seg, i + 1);
              i += 2;
              seg = i;
              continue;
            }
            val += text.slice(seg, i);
            i++;
            closed = true;
            break;
          }
          i++;
        }
        if (!closed) val += text.slice(seg, n);
        // 引号后面到分隔符之间的内容照收（宽松处理不规范的文件）
        const rest = i;
        while (i < n) {
          const c = text.charCodeAt(i);
          if (c === D || c === LF || c === CR) break;
          i++;
        }
        fields.push(val + text.slice(rest, i));
      } else {
        quoted.push(false);
        const s = i;
        while (i < n) {
          const c = text.charCodeAt(i);
          if (c === D || c === LF || c === CR) break;
          i++;
        }
        fields.push(text.slice(s, i));
      }
      if (i < n && text.charCodeAt(i) === D) {
        i++;
        continue;
      }
      break;
    }
    const end = i;
    let term = "";
    if (text.charCodeAt(i) === CR) term = text.charCodeAt(i + 1) === LF ? "\r\n" : "\r";
    else if (text.charCodeAt(i) === LF) term = "\n";
    i += term.length;
    out.push({ start, end, term, fields, quoted });
  }
  return out;
}

const CANDIDATES = [",", "\t", ";", "|"];

export function detectDelimiter(text: string, fileName = ""): string {
  if (/\.(tsv|tab)$/i.test(fileName)) return "\t";
  const sample = text.slice(0, 256 * 1024);
  let best = ",";
  let bestScore = -1;
  for (const d of CANDIDATES) {
    const recs = parseRecords(sample, d, 50);
    if (recs.length === 0) continue;
    const width = recs[0]!.fields.length;
    if (width < 2) continue;
    // 最后一条可能被截断，不算
    const body = recs.length > 2 ? recs.slice(0, -1) : recs;
    const same = body.filter((r) => r.fields.length === width).length / body.length;
    const score = same * 1000 + Math.min(width, 999);
    if (score > bestScore) {
      bestScore = score;
      best = d;
    }
  }
  return best;
}

let nextId = 1;

export function parseDoc(bytes: Uint8Array, fileName = ""): Doc {
  const dec = decode(bytes);
  if ("error" in dec) {
    return {
      encoding: "utf-8", delimiter: ",", eol: "\n", finalTerm: "", header: null, rows: [],
      colQuoted: [], readOnly: dec.error,
    };
  }
  const { text, encoding } = dec;
  const delimiter = detectDelimiter(text, fileName);
  const parsed = parseRecords(text, delimiter);
  const recs: Rec[] = parsed.map((p) => ({
    id: nextId++,
    fields: p.fields,
    quoted: p.quoted,
    raw: text.slice(p.start, p.end),
    term: p.term,
  }));
  const counts = new Map<string, number>();
  for (const p of parsed) if (p.term) counts.set(p.term, (counts.get(p.term) ?? 0) + 1);
  let eol = encoding === "gbk" ? "\r\n" : "\n";
  let max = 0;
  for (const [t, c] of counts) if (c > max) { max = c; eol = t; }

  const header = recs.shift() ?? null;
  let width = header?.fields.length ?? 0;
  for (const r of recs) if (r.fields.length > width) width = r.fields.length;
  const sample = recs.length ? recs.slice(0, 200) : header ? [header] : [];
  const colQuoted = Array.from({ length: width }, (_, c) => {
    let yes = 0, all = 0;
    for (const r of sample) if (c < r.quoted.length) { all++; if (r.quoted[c]) yes++; }
    return all > 0 && yes * 2 > all;
  });
  const doc: Doc = {
    encoding, delimiter, eol,
    finalTerm: parsed.length ? parsed[parsed.length - 1]!.term : "",
    header, rows: recs, colQuoted, readOnly: null,
  };
  if (!sameBytes(encode(serialize(doc), encoding), bytes)) {
    doc.readOnly = encoding === "gbk"
      ? "文件既不是 UTF-8 也不是能完整读出的 GBK，原样写回没有把握"
      : "文件读出来再写回会和原文件不一样";
  }
  return doc;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function quoteField(doc: Doc, value: string, quoted: boolean | undefined): string {
  const need =
    value.includes(doc.delimiter) || value.includes('"') || value.includes("\n") || value.includes("\r");
  return need || quoted ? '"' + value.replaceAll('"', '""') + '"' : value;
}

export function recText(doc: Doc, rec: Rec): string {
  if (rec.raw !== null) return rec.raw;
  return rec.fields.map((f, i) => quoteField(doc, f, rec.quoted[i] ?? doc.colQuoted[i])).join(doc.delimiter);
}

export function serialize(doc: Doc): string {
  const all = doc.header ? [doc.header, ...doc.rows] : doc.rows;
  const parts: string[] = [];
  for (let i = 0; i < all.length; i++) {
    const rec = all[i]!;
    parts.push(recText(doc, rec));
    parts.push(i < all.length - 1 ? rec.term || doc.eol : doc.finalTerm);
  }
  return parts.join("");
}

export function toBytes(doc: Doc): Uint8Array {
  return encode(serialize(doc), doc.encoding);
}

// ---- 编辑 ----

export type Op =
  | { type: "set"; rowId: number; col: number; value: string }
  | { type: "insert"; afterId: number | null; fields?: string[] }
  | { type: "delete"; rowId: number }
  | { type: "restore"; rowId: number; afterId: number | null };

/** 实际执行后的操作，带上撤销需要的信息 */
export type Applied =
  | { type: "set"; rowId: number; col: number; value: string; prev: string }
  | { type: "insert"; rowId: number; afterId: number | null; fields: string[] }
  | { type: "delete"; rowId: number; afterId: number | null }
  | { type: "restore"; rowId: number; afterId: number | null; fields: string[] };

export class EditError extends Error {}

export class Editor {
  private tombs = new Map<number, Rec>();
  constructor(public doc: Doc) {}

  width(): number {
    return Math.max(this.doc.header?.fields.length ?? 0, this.doc.colQuoted.length);
  }

  private indexOf(id: number): number {
    const i = this.doc.rows.findIndex((r) => r.id === id);
    if (i < 0) throw new EditError("这一行已经不在了");
    return i;
  }

  private insertAt(afterId: number | null): number {
    return afterId === null ? 0 : this.indexOf(afterId) + 1;
  }

  /** 先检查再改，出错时什么都不改 */
  apply(op: Op): Applied {
    const doc = this.doc;
    if (doc.readOnly) throw new EditError(doc.readOnly);
    if (!doc.header) throw new EditError("空文件，没有表头");
    switch (op.type) {
      case "set": {
        const rec = doc.rows[this.indexOf(op.rowId)]!;
        if (!Number.isInteger(op.col) || op.col < 0 || op.col >= this.width()) throw new EditError("没有这一列");
        if (typeof op.value !== "string") throw new EditError("值不对");
        if (!representable(op.value, doc.encoding)) throw new EditError(`有字符用 ${label(doc.encoding)} 存不了`);
        const prev = rec.fields[op.col] ?? "";
        if (prev !== op.value) {
          if (rec.raw !== null) rec.orig = { raw: rec.raw, fields: rec.fields.slice() };
          while (rec.fields.length <= op.col) rec.fields.push("");
          rec.fields[op.col] = op.value;
          rec.raw = null;
          if (rec.orig && sameFields(rec.fields, rec.orig.fields)) {
            rec.fields = rec.orig.fields.slice();
            rec.raw = rec.orig.raw;
          }
        }
        return { type: "set", rowId: op.rowId, col: op.col, value: op.value, prev };
      }
      case "insert": {
        const width = doc.header.fields.length;
        const fields = Array.from({ length: width }, (_, i) => String(op.fields?.[i] ?? ""));
        if (!fields.every((f) => representable(f, doc.encoding))) throw new EditError(`有字符用 ${label(doc.encoding)} 存不了`);
        const at = this.insertAt(op.afterId);
        const rec: Rec = { id: nextId++, fields, quoted: [], raw: null, term: "" };
        doc.rows.splice(at, 0, rec);
        return { type: "insert", rowId: rec.id, afterId: op.afterId, fields };
      }
      case "delete": {
        const i = this.indexOf(op.rowId);
        const afterId = i > 0 ? doc.rows[i - 1]!.id : null;
        const [rec] = doc.rows.splice(i, 1);
        this.tombs.set(rec!.id, rec!);
        return { type: "delete", rowId: op.rowId, afterId };
      }
      case "restore": {
        const rec = this.tombs.get(op.rowId);
        if (!rec) throw new EditError("这一行没法恢复了");
        const at = this.insertAt(op.afterId);
        this.tombs.delete(op.rowId);
        doc.rows.splice(at, 0, rec);
        return { type: "restore", rowId: rec.id, afterId: op.afterId, fields: rec.fields };
      }
    }
  }

}

/** 比较字段，忽略为了补齐而加在末尾的空字段 */
function sameFields(now: string[], orig: string[]): boolean {
  for (let i = 0; i < Math.max(now.length, orig.length); i++) {
    if (i >= orig.length) { if (now[i] !== "") return false; }
    else if (now[i] !== orig[i]) return false;
  }
  return true;
}

export function label(e: Encoding): string {
  return e === "utf-8" ? "UTF-8" : e === "utf-8-bom" ? "UTF-8 (BOM)" : "GBK";
}

export function delimiterLabel(d: string): string {
  return d === "," ? "逗号" : d === "\t" ? "制表符" : d === ";" ? "分号" : d === "|" ? "竖线" : d;
}
