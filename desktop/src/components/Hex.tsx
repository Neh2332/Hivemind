import { initials } from "@/lib/format";
import "./controls.css";

export type HexTone = "working" | "waiting" | "done" | "idle";

interface Props {
  label: string;
  tone?: HexTone;
  dot?: string;
  size?: "xs" | "sm" | "md";
}

export function Hex({ label, tone = "idle", dot, size }: Props) {
  const classes = ["hv-hex", size && `is-${size}`, tone !== "working" && `is-${tone}`].filter(Boolean).join(" ");
  const hex = (
    <span role="img" aria-label={label} className={classes}>
      {initials(label)}
    </span>
  );
  if (!dot) return hex;
  return (
    <span className="hv-hex-wrap">
      {hex}
      <i className="hv-dot hv-hex-dot" style={{ background: dot }} aria-hidden="true" />
    </span>
  );
}
