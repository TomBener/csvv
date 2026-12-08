import { describe, expect, test } from "bun:test";
import iconv from "iconv-lite";
import { Editor, parseDoc, toBytes, type Doc } from "../src/csv";

const utf8 = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);

const fixtures: Record<string, Uint8Array> = {
  plain: utf8("a,b,c\n1,2,3\n4,5,6\n"),
  bom: utf8("﻿名称,备注\n甲,乙\n"),
  gbk: new Uint8Array(iconv.encode("名称,备注\r\n苹果,红色\r\n", "gbk")),
  crlf: utf8("a,b\r\n1,2\r\n3,4\r\n"),
  mixed: utf8("a,b\r\n1,2\n3,4\r\n5,6"),
  noFinalNewline: utf8("a,b\n1,2"),
  quotedNewline: utf8('id,text\n1,"第一行\n第二行"\n2,"有""引号"""\n3,"a,b"\n'),
  quotedCrlf: utf8('id,text\r\n1,"x\r\ny"\r\n'),
  tab: utf8("a\tb\tc\n1\t2\t3\n"),
  semicolon: utf8("a;b;c\n1;2,5;3\n"),
  blankLines: utf8("a,b\n\n1,2\n\n"),
  ragged: utf8("a,b,c\n1,2\n1,2,3,4\n"),
  allQuoted: utf8('"a","b"\n"1","2"\n'),
  emptyQuoted: utf8('a,b\n"",x\n'),
  lenient: utf8('a,b\n"x"y,z\nq"r,s\n'),
  unclosed: utf8('a,b\n1,"open\n'),
  headerOnly: utf8("a,b"),
  empty: utf8(""),
  crOnly: utf8("a,b\r1,2\r"),
};

describe("原样写回", () => {
  for (const [name, bytes] of Object.entries(fixtures)) {
    test(name, () => {
      const doc = parseDoc(bytes);
      expect(doc.readOnly).toBeNull();
      expect(toBytes(doc)).toEqual(bytes);
    });
  }
});

describe("识别格式", () => {
  test("编码", () => {
    expect(parseDoc(fixtures.bom!).encoding).toBe("utf-8-bom");
    expect(parseDoc(fixtures.gbk!).encoding).toBe("gbk");
    expect(parseDoc(fixtures.plain!).encoding).toBe("utf-8");
  });
  test("分隔符", () => {
    expect(parseDoc(fixtures.tab!).delimiter).toBe("\t");
    expect(parseDoc(fixtures.semicolon!).delimiter).toBe(";");
    expect(parseDoc(fixtures.plain!).delimiter).toBe(",");
  });
  test("单元格里的换行", () => {
    const doc = parseDoc(fixtures.quotedNewline!);
    expect(doc.rows.length).toBe(3);
    expect(doc.rows[0]!.fields[1]).toBe("第一行\n第二行");
    expect(doc.rows[1]!.fields[1]).toBe('有"引号"');
  });
  test("UTF-16 只读", () => {
    expect(parseDoc(new Uint8Array([0xff, 0xfe, 0x61, 0]))!.readOnly).toContain("UTF-16");
  });
});

function edit(bytes: Uint8Array, f: (e: Editor, d: Doc) => void): string {
  const doc = parseDoc(bytes);
  f(new Editor(doc), doc);
  return text(toBytes(doc));
}

describe("编辑", () => {
  test("只改动那一条记录", () => {
    const src = 'id,text\r\n1,"多行\r\n内容"\r\n2,b\r\n3,"c"\r\n';
    const out = edit(utf8(src), (e, d) => e.apply({ type: "set", rowId: d.rows[1]!.id, col: 1, value: "新" }));
    expect(out).toBe('id,text\r\n1,"多行\r\n内容"\r\n2,新\r\n3,"c"\r\n');
  });

  test("需要时加引号，原来有引号的保留引号", () => {
    const out = edit(utf8('a,b\n"x",y\n'), (e, d) => {
      e.apply({ type: "set", rowId: d.rows[0]!.id, col: 1, value: "有,逗号" });
    });
    expect(out).toBe('a,b\n"x","有,逗号"\n');
  });

  test("全加引号的文件，新行也加引号", () => {
    const out = edit(fixtures.allQuoted!, (e, d) => e.apply({ type: "insert", afterId: d.rows[0]!.id, fields: ["3", ""] }));
    expect(out).toBe('"a","b"\n"1","2"\n"3",""\n');
  });

  test("改回原值，原文恢复", () => {
    const src = 'a,b\n"x"y,z\n';
    const out = edit(utf8(src), (e, d) => {
      const id = d.rows[0]!.id;
      e.apply({ type: "set", rowId: id, col: 1, value: "w" });
      e.apply({ type: "set", rowId: id, col: 1, value: "z" });
    });
    expect(out).toBe(src);
  });

  test("短行补列后改回，原文恢复", () => {
    const src = "a,b,c\n1\n";
    const out = edit(utf8(src), (e, d) => {
      const id = d.rows[0]!.id;
      e.apply({ type: "set", rowId: id, col: 2, value: "x" });
      expect(text(toBytes(d))).toBe("a,b,c\n1,,x\n");
      e.apply({ type: "set", rowId: id, col: 2, value: "" });
    });
    expect(out).toBe(src);
  });

  test("删除再恢复，字节不变", () => {
    for (const bytes of [fixtures.mixed!, fixtures.noFinalNewline!, fixtures.quotedNewline!, fixtures.blankLines!]) {
      const doc = parseDoc(bytes);
      const e = new Editor(doc);
      const ids = doc.rows.map((r) => r.id);
      const undo = [];
      for (const id of ids) undo.push(e.apply({ type: "delete", rowId: id }));
      for (const a of undo.reverse()) {
        if (a.type !== "delete") throw 0;
        e.apply({ type: "restore", rowId: a.rowId, afterId: a.afterId });
      }
      expect(toBytes(doc)).toEqual(bytes);
    }
  });

  test("删掉最后一行，保留文件末尾有无换行", () => {
    expect(edit(utf8("a\n1\n2"), (e, d) => e.apply({ type: "delete", rowId: d.rows[1]!.id }))).toBe("a\n1");
    expect(edit(utf8("a\n1\n2\n"), (e, d) => e.apply({ type: "delete", rowId: d.rows[1]!.id }))).toBe("a\n1\n");
  });

  test("在没有末尾换行的文件后面加行", () => {
    expect(edit(utf8("a,b\n1,2"), (e, d) => e.apply({ type: "insert", afterId: d.rows[0]!.id }))).toBe("a,b\n1,2\n,");
  });

  test("在开头加行，用文件的换行符", () => {
    expect(edit(fixtures.crlf!, (e) => e.apply({ type: "insert", afterId: null, fields: ["x", "y"] }))).toBe(
      "a,b\r\nx,y\r\n1,2\r\n3,4\r\n",
    );
  });

  test("GBK 存不了的字符拒绝写入", () => {
    const doc = parseDoc(fixtures.gbk!);
    const e = new Editor(doc);
    expect(() => e.apply({ type: "set", rowId: doc.rows[0]!.id, col: 1, value: "😀" })).toThrow();
    e.apply({ type: "set", rowId: doc.rows[0]!.id, col: 1, value: "绿色" });
    expect(iconv.decode(Buffer.from(toBytes(doc)), "gbk")).toBe("名称,备注\r\n苹果,绿色\r\n");
  });

  test("BOM 保留", () => {
    const out = toBytes(
      (() => {
        const d = parseDoc(fixtures.bom!);
        new Editor(d).apply({ type: "set", rowId: d.rows[0]!.id, col: 0, value: "丙" });
        return d;
      })(),
    );
    expect(Array.from(out.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    expect(text(out.slice(3))).toBe("名称,备注\n丙,乙\n");
  });

  test("只读文件拒绝编辑", () => {
    const doc = parseDoc(new Uint8Array([0xff, 0xfe, 0x61, 0]));
    expect(() => new Editor(doc).apply({ type: "insert", afterId: null })).toThrow();
  });
});
