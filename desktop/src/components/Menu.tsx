import { Check } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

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

export function Menu({ trigger, items, align = "right", title, className = "btn ghost icon sm" }: { trigger: ReactNode; items: MenuItem[]; align?: "left" | "right"; title?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div ref={ref} style={{ position: "relative", display: "inline-flex" }} onClick={(e) => e.stopPropagation()}>
      <button className={className} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open} title={title ?? "More actions"}>
        {trigger}
      </button>
      {open && (
        <div className="menu-pop hv-glass" role="menu" style={{ top: 28, [align]: 0 }}>
          {items
            .filter((i) => !i.hidden)
            .map((i, n) =>
              i.divider ? (
                <hr key={n} />
              ) : (
                <button
                  key={n}
                  role={i.checked === undefined ? "menuitem" : "menuitemradio"}
                  aria-checked={i.checked}
                  className={i.danger ? "danger" : ""}
                  onClick={() => {
                    setOpen(false);
                    i.onClick?.();
                  }}
                >
                  {i.checked === undefined ? i.icon : i.checked ? <Check size={14} /> : <span className="menu-blank" />}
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
      )}
    </div>
  );
}
