import type { ButtonHTMLAttributes, ReactNode } from "react";
import "./SessionPill.css";

interface Props extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onSelect" | "children"> {
  label: string;
  active?: boolean;
  busy?: boolean;
  status?: string;
  onSelect?: () => void;
  children?: ReactNode;
}

export function SessionPill({ label, active, busy, status, onSelect, children, ...rest }: Props) {
  const pressed = rest.role === "tab" ? undefined : !!active;
  return (
    <button type="button" aria-pressed={pressed} {...rest} className={active ? "hm-session is-active" : "hm-session"} onClick={onSelect}>
      <span className={busy ? "hm-session-dot is-busy" : "hm-session-dot"} aria-hidden="true" />
      <span className="truncate">{label}</span>
      {children}
      <span className="sr-only"> ({status ?? (busy ? "working" : "idle")})</span>
    </button>
  );
}
