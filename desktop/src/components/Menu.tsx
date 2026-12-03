import { Check } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useOverlay } from "@/lib/overlays";
import { useRoving } from "@/lib/roving";

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  hidden?: boolean;
  divider?: boolean;
  hint?: string;
  checked?: boolean;
  onClick?: () => void;
}

function MenuPop({ items, align, side, onPick, onLeave }: { items: MenuItem[]; align: "left" | "right"; side: "up" | "down"; onPick: (item: MenuItem) => void; onLeave: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const { onKeyDown, focusIndex } = useRoving(ref, { orientation: "vertical", selector: '[role^="menuitem"]' });
  useEffect(() => focusIndex(0), [focusIndex]);
  return (
    <div ref={ref} className="menu-pop hv-glass" role="menu" style={{ [side === "up" ? "bottom" : "top"]: 28, [align]: 0 }} onKeyDown={(e) => (e.key === "Tab" ? onLeave() : onKeyDown(e))}>
      {items
        .filter((i) => !i.hidden)
        .map((i, n) =>
          i.divider ? (
            <hr key={n} />
          ) : (
            <button key={n} role={i.checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={i.checked} className={i.danger ? "danger" : ""} onClick={() => onPick(i)}>
              {i.checked === undefined ? i.icon : i.checked ? <Check size={14} aria-hidden="true" /> : <span className="menu-blank" />}
              {i.hint ? (
                <span className="menu-text">
                  {i.label}
                  <small>{i.hint}</small>
                </span>
              ) : (
                i.label
              )}
            </button>
          ),
        )}
    </div>
  );
}

export function Menu({ trigger, items, align = "right", side = "down", title, className = "btn ghost icon sm" }: { trigger: ReactNode; items: MenuItem[]; align?: "left" | "right"; side?: "up" | "down"; title?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const shut = () => {
    setOpen(false);
    button.current?.focus();
  };
  useOverlay(open, shut);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <div ref={ref} style={{ position: "relative", display: "inline-flex" }} onClick={(e) => e.stopPropagation()}>
      <button ref={button} className={className} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open} title={title ?? "More actions"}>
        {trigger}
      </button>
      {open && (
        <MenuPop
          items={items}
          align={align}
          side={side}
          onLeave={shut}
          onPick={(i) => {
            shut();
            i.onClick?.();
          }}
        />
      )}
    </div>
  );
}
