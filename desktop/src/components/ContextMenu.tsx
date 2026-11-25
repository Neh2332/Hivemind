import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useOpener, useOverlay } from "@/lib/overlays";
import "./ContextMenu.css";

export interface ContextMenuItem {
  label: string;
  icon?: ReactNode;
  onSelect?: () => void;
  disabled?: boolean;
  danger?: boolean;
  divider?: boolean;
  hint?: string;
}

export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
  label?: string;
}

const MARGIN = 6;
let seq = 0;

export const contextKey = (e: { key: string; shiftKey: boolean }) => e.key === "ContextMenu" || (e.shiftKey && e.key === "F10");

export function ContextMenu({ x, y, items, label, onClose }: ContextMenuState & { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useOverlay(true, onClose);
  const opener = useOpener(true);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;
    const left = Math.max(MARGIN, Math.min(x, vw - r.width - MARGIN));
    const top = y + r.height + MARGIN > vh ? Math.max(MARGIN, y - r.height) : y;
    setPos({ left, top: Math.max(MARGIN, Math.min(top, vh - r.height - MARGIN)) });
  }, [x, y, items]);

  useEffect(() => {
    const prev = opener.current as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus();
    const close = () => closeRef.current();
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab") e.preventDefault();
    };
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Node) || !ref.current?.contains(e.target)) close();
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("contextmenu", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("contextmenu", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      if (prev && document.contains(prev)) prev.focus?.();
    };
  }, [opener]);

  const move = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const all = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? []);
    if (!all.length) return;
    const i = all.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (e.key === "ArrowDown") next = i < 0 ? 0 : (i + 1) % all.length;
    else if (e.key === "ArrowUp") next = i <= 0 ? all.length - 1 : i - 1;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = all.length - 1;
    else return;
    e.preventDefault();
    all[next].focus();
  };

  return createPortal(
    <div
      ref={ref}
      className="ctx-menu hv-glass"
      role="menu"
      aria-label={label ?? "Actions"}
      style={{ left: pos.left, top: pos.top }}
      onKeyDown={move}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item, n) =>
        item.divider ? (
          <div key={n} className="ctx-sep" role="separator" />
        ) : (
          <button
            key={n}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={item.danger ? "danger" : ""}
            disabled={item.disabled}
            onClick={() => {
              closeRef.current();
              item.onSelect?.();
            }}
          >
            <span className="ctx-icon">{item.icon}</span>
            <span className="grow">{item.label}</span>
            {item.hint && <span className="ctx-hint">{item.hint}</span>}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}

export function useContextMenu() {
  const [menu, setMenu] = useState<(ContextMenuState & { id: number }) | null>(null);
  const close = useCallback(() => setMenu(null), []);
  const openAt = useCallback((x: number, y: number, items: ContextMenuItem[], label?: string) => setMenu({ x, y, items, label, id: ++seq }), []);
  const openFor = useCallback(
    (e: React.MouseEvent | React.KeyboardEvent, items: ContextMenuItem[], label?: string) => {
      e.preventDefault();
      e.stopPropagation();
      if ("clientX" in e && (e.clientX || e.clientY)) {
        openAt(e.clientX, e.clientY, items, label);
        return;
      }
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      openAt(r.left + 16, r.bottom, items, label);
    },
    [openAt],
  );
  const element = menu ? <ContextMenu key={menu.id} x={menu.x} y={menu.y} items={menu.items} label={menu.label} onClose={close} /> : null;
  return { menu, openAt, openFor, close, element };
}
