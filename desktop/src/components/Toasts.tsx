import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { holdToast, type Toast, useToasts } from "@/lib/toast";
import "./Toasts.css";

const ICONS = { info: Info, success: CheckCircle2, error: XCircle, warning: AlertTriangle };
const WORDS = { info: "Info:", success: "Success:", error: "Error:", warning: "Warning:" };

function ToastItem({ t, dismiss }: { t: Toast; dismiss: (id: number) => void }) {
  const Icon = ICONS[t.kind];
  return (
    <div
      className={`toast hv-glass hv-pop ${t.kind}`}
      onMouseEnter={() => holdToast(t.id, "hover", true)}
      onMouseLeave={() => holdToast(t.id, "hover", false)}
      onFocus={() => holdToast(t.id, "focus", true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && holdToast(t.id, "focus", false)}
    >
      <Icon size={16} className="toast-icon" aria-hidden="true" />
      <div className="grow">
        <div className="toast-title">
          <span className="sr-only">{WORDS[t.kind]}</span> {t.title}
        </div>
        {t.body && <div className="toast-body selectable">{t.body}</div>}
        {t.action && (
          <button
            className="btn sm toast-action"
            onClick={() => {
              dismiss(t.id);
              t.action?.run();
            }}
          >
            {t.action.label}
          </button>
        )}
      </div>
      <button className="btn ghost icon sm" onClick={() => dismiss(t.id)} aria-label="Dismiss notification">
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

export function Toasts() {
  const { toasts, dismiss } = useToasts();
  const errors = toasts.filter((t) => t.kind === "error");
  const others = toasts.filter((t) => t.kind !== "error");
  return (
    <div className="toasts">
      <div className="toast-region" role="status" aria-live="polite">
        {others.map((t) => (
          <ToastItem key={t.id} t={t} dismiss={dismiss} />
        ))}
      </div>
      <div className="toast-region" role="alert" aria-live="assertive">
        {errors.map((t) => (
          <ToastItem key={t.id} t={t} dismiss={dismiss} />
        ))}
      </div>
    </div>
  );
}
