import { AlertTriangle, X, XCircle } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { backdropClicked, isTop, restoreFocus, useOpener, useOverlay } from "@/lib/overlays";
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
  role?: "dialog" | "alertdialog";
}

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

export function trapTab(e: { key: string; shiftKey: boolean; preventDefault: () => void }, root: HTMLElement) {
  if (e.key !== "Tab") return;
  const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.hasAttribute("disabled"));
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement as HTMLElement | null;
  if (!active || active === root || !root.contains(active)) {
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

export function Modal({ title, onClose, children, footer, width = 560, tone = "default", dismissable = true, role }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const mark = tone === "default" ? null : TONE_MARK[tone];
  const close = useOverlay(true, () => dismissable && onClose());
  const opener = useOpener(true);

  useEffect(() => {
    const prev = opener.current;
    const root = ref.current;
    const first = ["[data-autofocus]", "[autofocus]", "input, textarea, select", ".modal-foot button.primary", ".modal-foot button", "button"]
      .map((sel) => root?.querySelector<HTMLElement>(sel))
      .find(Boolean);
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (root && isTop(close)) trapTab(e, root);
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      restoreFocus(prev && root?.contains(prev) ? null : prev);
    };
  }, [close, opener]);

  return (
    <div className="modal-backdrop" onClick={(e) => dismissable && backdropClicked(e) && onClose()}>
      <div
        ref={ref}
        className={`modal hv-glass-strong ${tone}`}
        style={{ width }}
        role={role ?? (tone === "danger" ? "alertdialog" : "dialog")}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
      >
        <div className="modal-head">
          {mark && (
            <span className={`modal-tone ${tone}`}>
              <mark.Icon size={13} aria-hidden="true" />
              {mark.word}
            </span>
          )}
          <h2 className="modal-title" id={titleId}>
            {title}
          </h2>
          {dismissable && (
            <button className="btn ghost icon sm" onClick={onClose} aria-label="Close">
              <X size={15} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="modal-body" id={bodyId}>
          {children}
        </div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}
