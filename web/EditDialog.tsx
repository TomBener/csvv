// 触屏上编辑单元格：弹出对话框，而不是在小格子里改
import { useEffect, useRef, useState } from "react";
import { keepCrlf } from "./FieldEditor";

interface Props {
  column: string;
  value: string;
  readOnly: boolean;
  onSave: (value: string) => void;
  onOpenRecord: () => void;
  onClose: () => void;
}

export function EditDialog(p: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState(p.value);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    // 光标放到末尾
    const t = area.current;
    if (t && !p.readOnly) t.setSelectionRange(t.value.length, t.value.length);
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="edit-dialog"
      aria-labelledby="edit-dialog-title"
      onClose={(e) => {
        const d = e.currentTarget;
        if (d.returnValue === "save") {
          const v = keepCrlf(p.value, draft);
          if (v !== p.value) p.onSave(v);
        } else if (d.returnValue === "record") p.onOpenRecord();
        d.returnValue = "";
        p.onClose();
      }}
    >
      <form method="dialog">
        <h1 id="edit-dialog-title">{p.column}</h1>
        <textarea
          ref={area}
          aria-labelledby="edit-dialog-title"
          value={draft}
          readOnly={p.readOnly}
          autoFocus={!p.readOnly}
          spellCheck={false}
          onChange={(e) => setDraft(e.target.value)}
        />
        <div className="dialog-actions">
          <button value="record" className="link-btn">
            打开整条
          </button>
          <span className="spacer" />
          <button value="cancel">{p.readOnly ? "关闭" : "取消"}</button>
          {!p.readOnly && (
            <button value="save" className="primary">
              保存
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}
