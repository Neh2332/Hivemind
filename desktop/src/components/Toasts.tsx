import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { useToasts } from "@/lib/toast";
import "./Toasts.css";

const ICONS = { info: Info, success: CheckCircle2, error: XCircle, warning: AlertTriangle };

export function Toasts() {
  const { toasts, dismiss } = useToasts();
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => {
        const Icon = ICONS[t.kind];
        return (
          <div key={t.id} className={`toast hv-glass hv-pop ${t.kind}`}>
            <Icon size={16} className="toast-icon" />
            <div className="grow">
              <div className="toast-title">{t.title}</div>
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
            <button className="btn ghost icon sm" onClick={() => dismiss(t.id)} aria-label="Dismiss">
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
