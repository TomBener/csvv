// 编辑一个单元格的文本框：失焦即写回，Esc 放弃
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

interface Props {
  value: string;
  onCommit: (value: string) => void;
  /** 表格里 Enter 提交、Shift+Enter 换行；单条记录里 Enter 换行、⌘/Ctrl+Enter 提交 */
  enterCommits?: boolean;
  autoFocus?: boolean;
  readOnly?: boolean;
  className?: string;
  label?: string;
  id?: string;
  onDone?: () => void;
  onTab?: (back: boolean) => void;
}

/** 文本框会把 \r\n 变成 \n；原值用 \r\n 的，写回时还用 \r\n */
export function keepCrlf(original: string, edited: string): string {
  return original.includes("\r\n") ? edited.replace(/\r?\n/g, "\r\n") : edited;
}

export function FieldEditor(p: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const draft = useRef<string | null>(null);
  const [, rerender] = useState(0);

  useEffect(() => {
    if (p.autoFocus && ref.current) {
      const el = ref.current;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, [p.autoFocus]);

  const commit = () => {
    let d = draft.current;
    draft.current = null;
    if (d === null) return;
    d = keepCrlf(p.value, d);
    if (d !== p.value) p.onCommit(d);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // 输入法正在选字时的 Enter 不算提交
    const composing = e.nativeEvent.isComposing || e.keyCode === 229;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      draft.current = null;
      rerender((n) => n + 1);
      e.currentTarget.blur();
    } else if (e.key === "Enter") {
      const submit = p.enterCommits ? !e.shiftKey && !e.altKey : e.metaKey || e.ctrlKey;
      if (!submit) return;
      e.preventDefault();
      if (composing) return;
      e.currentTarget.blur();
    } else if (e.key === "Tab" && p.onTab) {
      e.preventDefault();
      commit();
      p.onTab(e.shiftKey);
    }
  };

  return (
    <textarea
      ref={ref}
      id={p.id}
      aria-label={p.label}
      className={p.className}
      value={draft.current ?? p.value}
      readOnly={p.readOnly}
      rows={1}
      spellCheck={false}
      onChange={(e) => {
        draft.current = e.target.value;
        rerender((n) => n + 1);
      }}
      onBlur={() => {
        commit();
        rerender((n) => n + 1);
        p.onDone?.();
      }}
      onKeyDown={onKeyDown}
    />
  );
}
