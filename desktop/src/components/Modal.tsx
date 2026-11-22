import { AlertTriangle, X, XCircle } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";
import "./Modal.css";

const TONE_MARK = { warning: { Icon: AlertTriangle, word: "Warning" }, danger: { Icon: XCircle, word: "Danger" } };

interface Props {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  tone?: "default" | "warning" | "danger";
  dismissable?: boolean;
}

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

export function Modal({ title, onClose, children, footer, width = 560, tone = "default", dismissable = true }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const mark = tone === "default" ? null : TONE_MARK[tone];

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const root = ref.current;
    const first = ["[data-autofocus]", "[autofocus]","input, textarea, select", ".modal-foot button.primary", ".modal-foot button", "button"]
      .map((sel) => root?.querySelector<HTMLElement>(sel))
      .find(Boolean);
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dismissable) {
        e.stopPropagation();
        onClose();
      } else if (e.key === "Tab" && root) {
        const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.hasAttribute("disabled"));
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (!active || !root.contains(active)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      prev?.focus?.();
    };
  }, [onClose, dismissable]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => dismissable && e.target === e.currentTarget && onClose()}>
      <div ref={ref} className={`modal hv-glass-strong ${tone}`} style={{ width }} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="modal-head">
          {mark && (
            <span className={`modal-tone ${tone}`}>
              <mark.Icon size={13} aria-hidden="true" />
              {mark.word}
            </span>
          )}
          <div className="modal-title" id={titleId}>{title}</div>
          {dismissable && (
            <button className="btn ghost icon sm" onClick={onClose} aria-label="Close">
              <X size={15} />
            </button>
          )}
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}
