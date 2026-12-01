import "./SessionPill.css";

interface Props {
  label: string;
  active?: boolean;
  busy?: boolean;
  onSelect?: () => void;
}

export function SessionPill({ label, active, busy, onSelect }: Props) {
  return (
    <button type="button" className="hm-session" aria-pressed={!!active} onClick={onSelect}>
      <span className={busy ? "hm-session-dot is-busy" : "hm-session-dot"} aria-hidden="true" />
      {label}
      <span className="sr-only"> ({busy ? "working" : "idle"})</span>
    </button>
  );
}
