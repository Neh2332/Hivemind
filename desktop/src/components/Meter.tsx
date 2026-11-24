import "./controls.css";

interface Props {
  value: number;
  max: number;
  label: string;
  text?: string;
  valueText?: string;
  tone?: "ok" | "warn" | "fail";
}

export function Meter({ value, max, label, text, valueText, tone }: Props) {
  const top = Math.max(max, 0);
  const now = Math.min(Math.max(value, 0), top);
  const shown = text ?? `${value} of ${max}`;
  return (
    <span className="hv-meter">
      <span className="hv-meter-label">{label}</span>
      <span
        className={tone ? `hv-bar is-${tone}` : "hv-bar"}
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={top}
        aria-valuenow={now}
        aria-valuetext={valueText ?? shown}
      >
        <span style={{ width: `${top ? (now / top) * 100 : 0}%` }} />
      </span>
      <span className="hv-meter-text">{shown}</span>
    </span>
  );
}
