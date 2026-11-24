import type { ReactNode } from "react";

interface Action {
  label: string;
  onClick: () => void;
}

interface Props {
  icon?: ReactNode;
  title: string;
  body: ReactNode;
  action?: Action & { keys?: string };
  secondary?: Action;
}

export function EmptyState({ icon, title, body, action, secondary }: Props) {
  return (
    <div className="hv-empty">
      {icon && (
        <span className="hv-empty-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <h2>{title}</h2>
      <p>{body}</p>
      {(action || secondary) && (
        <div className="hv-empty-actions">
          {action && (
            <button type="button" className="btn primary" title={action.keys ? `${action.label} (${action.keys})` : undefined} onClick={action.onClick}>
              {action.label}
            </button>
          )}
          {secondary && (
            <button type="button" className="btn" onClick={secondary.onClick}>
              {secondary.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
