// 页面和后台之间的消息
import type { Applied, Op } from "./csv";

export type { Applied, Op };

export interface Settings {
  /** 表格里隐藏的列（按列名） */
  hidden: string[];
  /** 固定在左边的列（按列名） */
  pinned: string[];
  widths: Record<string, number>;
  sort: { col: string; dir: "asc" | "desc" } | null;
  /** 长文本换行 */
  wrap: boolean;
  /** 卡片和看板上显示什么；列名为 null 或找不到时自动挑 */
  card: { title: string | null; body: string | null; fields: string[] };
  /** 看板按哪一列分组 */
  board: { group: string | null };
}

export const defaultSettings: Settings = {
  hidden: [], pinned: [], widths: {}, sort: null, wrap: true,
  card: { title: null, body: null, fields: [] },
  board: { group: null },
};

export function cleanSettings(x: unknown): Settings {
  const s = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((i): i is string => typeof i === "string") : []);
  const widths: Record<string, number> = {};
  if (s.widths && typeof s.widths === "object") {
    for (const [k, v] of Object.entries(s.widths)) if (typeof v === "number" && v >= 40 && v <= 2000) widths[k] = Math.round(v);
  }
  const sort = s.sort as Settings["sort"];
  const card = (s.card && typeof s.card === "object" ? s.card : {}) as Record<string, unknown>;
  const board = (s.board && typeof s.board === "object" ? s.board : {}) as Record<string, unknown>;
  const name = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    hidden: strings(s.hidden),
    pinned: strings(s.pinned),
    widths,
    sort: sort && typeof sort.col === "string" && (sort.dir === "asc" || sort.dir === "desc") ? { col: sort.col, dir: sort.dir } : null,
    wrap: typeof s.wrap === "boolean" ? s.wrap : true,
    card: { title: name(card.title), body: name(card.body), fields: strings(card.fields) },
    board: { group: name(board.group) },
  };
}

export interface Meta {
  name: string;
  dir: string;
  encoding: string;
  delimiter: string;
  eol: string;
  /** 不能写时的原因 */
  readOnly: string | null;
}

export type ServerMsg =
  | { type: "hello"; clientId: string }
  | {
      type: "snapshot";
      gen: string;
      meta: Meta;
      columns: string[];
      rows: [number, string[]][];
      settings: Settings;
      notice?: string;
    }
  | { type: "op"; gen: string; op: Applied; opId?: string; from: string }
  | { type: "reject"; opId: string; message: string }
  | { type: "settings"; settings: Settings }
  | { type: "meta"; meta: Meta }
  | { type: "error"; message: string };

export type ClientMsg =
  | { type: "op"; gen: string; op: Op; opId: string }
  /** 只发改了的项，后台合并，免得旧页面或另一台设备把别的设置冲掉 */
  | { type: "settings"; patch: Partial<Settings> };
