// 显示用的派生数据：列的顺序和宽度，搜索、筛选、排序后的行
import type { Settings } from "../src/protocol";
import type { Row } from "./conn";

/** 表格里要显示的列（下标），固定的列排在前面 */
export function tableColumns(columns: string[], s: Settings): { cols: number[]; pinnedCount: number } {
  const hidden = new Set(s.hidden);
  const pinned = new Set(s.pinned);
  const left: number[] = [];
  const rest: number[] = [];
  columns.forEach((name, i) => {
    if (hidden.has(name)) return;
    (pinned.has(name) ? left : rest).push(i);
  });
  return { cols: [...left, ...rest], pinnedCount: left.length };
}

/** 中日韩字符按两个宽度算 */
function displayLength(s: string): number {
  let n = 0;
  for (const ch of s.slice(0, 200)) n += ch.charCodeAt(0) > 0x2e80 ? 2 : 1;
  return n;
}

/** 按表头和前 200 行估一个列宽 */
export function guessWidths(columns: string[], rows: Row[]): number[] {
  const sample = rows.slice(0, 200);
  return columns.map((name, c) => {
    let total = 0;
    let longest = 0;
    for (const r of sample) {
      const len = displayLength(r.fields[c] ?? "");
      total += len;
      if (len > longest) longest = len;
    }
    const avg = sample.length ? total / sample.length : 0;
    const want = Math.max(displayLength(name) + 3, Math.min(longest, avg * 1.6));
    return Math.round(Math.min(320, Math.max(72, want * 7.5 + 20)));
  });
}

export interface Filter {
  col: number;
  text: string;
}

const collator = new Intl.Collator("zh", { numeric: true, sensitivity: "base" });
const lowerCache = new WeakMap<string[], string>();

function haystack(fields: string[]): string {
  let s = lowerCache.get(fields);
  if (s === undefined) {
    s = fields.join("\u0001").toLowerCase();
    lowerCache.set(fields, s);
  }
  return s;
}

function asNumber(v: string): number | null {
  const t = v.trim().replace(/,/g, "");
  if (!t || !/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?%?$/i.test(t)) return null;
  return Number.parseFloat(t);
}

export function viewRows(
  rows: Row[],
  columns: string[],
  sort: Settings["sort"],
  query: string,
  filters: Filter[],
): Row[] {
  let out = rows;
  const q = query.trim().toLowerCase();
  if (q) {
    const words = q.split(/\s+/);
    out = out.filter((r) => {
      const h = haystack(r.fields);
      return words.every((w) => h.includes(w));
    });
  }
  for (const f of filters) {
    const t = f.text.trim().toLowerCase();
    if (!t) continue;
    out = out.filter((r) => (r.fields[f.col] ?? "").toLowerCase().includes(t));
  }
  const col = sort ? columns.indexOf(sort.col) : -1;
  if (sort && col >= 0) {
    const dir = sort.dir === "asc" ? 1 : -1;
    const keyed = out.map((r) => {
      const v = r.fields[col] ?? "";
      return { r, v, n: asNumber(v) };
    });
    keyed.sort((a, b) => {
      // 空值总在最后
      if (!a.v.trim() || !b.v.trim()) return (a.v.trim() ? 0 : 1) - (b.v.trim() ? 0 : 1);
      if (a.n !== null && b.n !== null) return dir * (a.n - b.n);
      return dir * collator.compare(a.v, b.v);
    });
    out = keyed.map((k) => k.r);
  }
  return out;
}

// ---- 卡片和看板：没指定时自动挑列 ----

export interface CardSpec {
  title: number;
  /** -1 表示不显示正文 */
  body: number;
  fields: number[];
}

interface ColStats {
  filled: number;
  numeric: number;
  avg: number;
  distinct: number;
}

/** 前 500 行里每列的情况；不同值超过 30 个就不再数 */
export function columnStats(columns: string[], rows: Row[]): ColStats[] {
  const sample = rows.slice(0, 500);
  return columns.map((_, c) => {
    let filled = 0, numeric = 0, total = 0;
    const seen = new Set<string>();
    for (const r of sample) {
      const v = r.fields[c] ?? "";
      if (seen.size <= 30) seen.add(v);
      if (!v.trim()) continue;
      filled++;
      total += v.length;
      if (asNumber(v) !== null) numeric++;
    }
    const n = sample.length || 1;
    return { filled: filled / n, numeric: filled ? numeric / filled : 0, avg: filled ? total / filled : 0, distinct: seen.size };
  });
}

export function cardSpec(columns: string[], s: Settings, stats: ColStats[]): CardSpec {
  const find = (name: string | null) => (name === null ? -1 : columns.indexOf(name));
  let title = find(s.card.title);
  if (title < 0) {
    // 第一个大多有值、不是数字、不太长的列
    title = stats.findIndex((st) => st.filled > 0.5 && st.numeric < 0.5 && st.avg < 80);
    if (title < 0) title = 0;
  }
  let body: number;
  if (s.card.body === "") body = -1;
  else {
    body = find(s.card.body);
    if (body < 0) {
      let best = -1;
      stats.forEach((st, c) => {
        if (c !== title && st.avg >= 20 && (best < 0 || st.avg > stats[best]!.avg)) best = c;
      });
      body = best;
    }
  }
  const fields = s.card.fields.map((f) => columns.indexOf(f)).filter((c) => c >= 0 && c !== title && c !== body);
  return { title, body, fields };
}

/** 看板分组列：指定的，或不同值最少（至少 2 个、最多 30 个）的短列 */
export function boardGroup(columns: string[], s: Settings, stats: ColStats[], spec: CardSpec): number {
  const named = s.board.group === null ? -1 : columns.indexOf(s.board.group);
  if (named >= 0) return named;
  let best = -1;
  stats.forEach((st, c) => {
    if (c === spec.title || c === spec.body || st.distinct < 2 || st.distinct > 30 || st.avg > 30) return;
    if (best < 0 || st.distinct < stats[best]!.distinct) best = c;
  });
  return best;
}

export interface Lane {
  value: string;
  rows: Row[];
}

/**
 * 按分组列分道。道的顺序按值在文件里第一次出现的顺序，空值放最后。
 * prev 是上一次的顺序：已有的道保持位置（拖走最后一张卡也不消失），新值排在后面。
 */
export function lanes(
  all: Row[],
  shown: Row[],
  valueOf: (r: Row) => string,
  prev: string[] = [],
  max = 50,
): { lanes: Lane[]; more: number; order: string[] } {
  const byValue = new Map<string, Lane>();
  for (const v of prev) if (v !== "") byValue.set(v, { value: v, rows: [] });
  for (const r of all) {
    const v = valueOf(r);
    if (v !== "" && !byValue.has(v)) byValue.set(v, { value: v, rows: [] });
  }
  for (const r of shown) {
    const v = valueOf(r);
    if (v !== "" && !byValue.has(v)) byValue.set(v, { value: v, rows: [] });
  }
  const empty: Lane = { value: "", rows: [] };
  const list = [...byValue.values(), empty];
  byValue.set("", empty);
  for (const r of shown) byValue.get(valueOf(r))!.rows.push(r);
  const order = list.map((l) => l.value);
  const more = Math.max(0, list.length - max);
  return { lanes: more ? [...list.slice(0, max - 1), empty] : list, more, order };
}
