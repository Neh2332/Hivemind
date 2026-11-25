import { X } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { isTop, restoreFocus, useOpener, useOverlay } from "@/lib/overlays";
import { trapTab } from "../Modal";

interface Props {
  open: boolean;
  onClose: () => void;
  title: string;
  children?: ReactNode;
  id?: string;
  side?: "left" | "right";
}

export function Drawer({ open, onClose, title, children, id, side = "right" }: Props) {
  const ref = useRef<HTMLElement>(null);
  const close = useOverlay(open, () => {
    if (!document.querySelector(".modal-backdrop, .palette-backdrop")) onClose();
  });

  const opener = useOpener(open);

  useEffect(() => {
    if (!open) return;
    const before = opener.current;
    ref.current?.focus();
    return () => restoreFocus(before);
  }, [open, opener]);

  if (!open) return null;
  return (
    <aside
      ref={ref}
      id={id}
      tabIndex={-1}
      className="hv-glass hv-drawer"
      data-side={side}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onKeyDown={(e) => ref.current && isTop(close) && trapTab(e, ref.current)}
    >
      <div className="row">
        <h2 className="grow">{title}</h2>
        <button type="button" className="btn ghost icon sm" onClick={onClose} aria-label="Close">
          <X size={15} aria-hidden="true" />
        </button>
      </div>
      {children}
    </aside>
  );
}
