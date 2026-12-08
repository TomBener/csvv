// 弹出菜单：popover + invoker command；不支持 focusgroup 的浏览器补上方向键
import { useEffect, useId, useRef, useState, type ReactNode, type KeyboardEvent } from "react";

const nativeFocusgroup = typeof HTMLElement !== "undefined" && "focusGroup" in HTMLElement.prototype;

/** React 的类型里还没有 commandfor / command */
export function invoker(target: string) {
  return { commandfor: target, command: "toggle-popover" } as Record<string, string>;
}

function arrowKeys(e: KeyboardEvent<HTMLDivElement>) {
  if (nativeFocusgroup || !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const cur = items.indexOf(document.activeElement as HTMLButtonElement);
  if (cur < 0) return;
  e.preventDefault();
  const next =
    e.key === "Home" ? 0 : e.key === "End" ? items.length - 1
    : (cur + (e.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
  items[next]!.focus({ preventScroll: true });
}

interface MenuProps {
  trigger: ReactNode;
  triggerClass?: string;
  triggerLabel?: string;
  /** 只在打开时渲染菜单项（菜单很多时用） */
  lazy?: boolean;
  children: (close: () => void) => ReactNode;
}

/** 按钮加菜单；children 拿到 close() 在执行命令后关菜单 */
export function Menu({ trigger, triggerClass, triggerLabel, lazy, children }: MenuProps) {
  const id = "menu" + useId().replace(/[^a-z0-9]/gi, "");
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const el = pop.current!;
    const onToggle = (e: Event) => setOpen((e as ToggleEvent).newState === "open");
    el.addEventListener("toggle", onToggle);
    return () => el.removeEventListener("toggle", onToggle);
  }, []);
  // 不支持 focusgroup 的浏览器（Safari、Firefox）补上菜单的角色
  useEffect(() => {
    if (!open || nativeFocusgroup) return;
    const el = pop.current!;
    el.querySelector("[focusgroup]")?.setAttribute("role", "menu");
    el.querySelectorAll("button:not([role])").forEach((b) => b.setAttribute("role", "menuitem"));
  }, [open]);
  const close = () => pop.current?.hidePopover();
  return (
    <>
      <button
        type="button"
        id={id + "-t"}
        className={triggerClass}
        aria-label={triggerLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        {...invoker(id)}
      >
        {trigger}
      </button>
      <div id={id} popover="auto" ref={pop} className="menu">
        <div {...({ focusgroup: "menu nomemory" } as object)} aria-labelledby={id + "-t"} onKeyDown={arrowKeys}>
          {(!lazy || open) && children(close)}
        </div>
      </div>
    </>
  );
}

interface PanelProps {
  trigger: ReactNode;
  triggerClass?: string;
  label: string;
  children: ReactNode;
}

/** 按钮加弹出面板（不是菜单：里面有复选框等控件，用 Tab 走） */
export function Panel({ trigger, triggerClass, label, children }: PanelProps) {
  const id = "panel" + useId().replace(/[^a-z0-9]/gi, "");
  return (
    <>
      <button type="button" className={triggerClass} {...invoker(id)}>
        {trigger}
      </button>
      <div id={id} popover="auto" className="panel" role="dialog" aria-label={label}>
        {children}
      </div>
    </>
  );
}
