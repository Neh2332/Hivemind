import { useId } from "react";
import "./controls.css";
import "../ui/Switch.css";

interface Props {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}

export function Switch({ checked, onChange, label, description, disabled }: Props) {
  const labelId = useId();
  const descId = useId();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelId}
      aria-describedby={description ? descId : undefined}
      disabled={disabled}
      className="hv-switch"
      onClick={() => onChange(!checked)}
    >
      <span className="hv-switch-text">
        <b id={labelId}>{label}</b>
        {description && <span id={descId}>{description}</span>}
      </span>
      <span className="hv-switch-state" aria-hidden="true">{checked ? "On" : "Off"}</span>
      <span className="hv-track" aria-hidden="true" />
    </button>
  );
}
