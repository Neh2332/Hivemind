import type { ReactNode } from "react";
import { Meter } from "@/components/Meter";
import "./StatTile.css";

interface Props {
  label: string;
  value: ReactNode;
  caption?: ReactNode;
  progress?: { value: number; max: number; label?: string };
  failing?: boolean;
  href?: string;
  onOpen?: () => void;
}

export function StatTile({ label, value, caption, progress, failing, href, onOpen }: Props) {
  const body = (
    <>
      <span className="hm-stat-label">{label}</span>
      <span className={failing ? "hm-stat-value is-failing" : "hm-stat-value"}>{value}</span>
      {progress && <Meter value={progress.value} max={progress.max} label={progress.label ?? label} text="" valueText={`${Math.round(progress.max ? (progress.value / progress.max) * 100 : 0)}%`} />}
      {caption && <span className="hm-stat-label">{caption}</span>}
    </>
  );
  if (onOpen)
    return (
      <button type="button" className="hm-stat is-link" onClick={onOpen}>
        {body}
      </button>
    );
  return href ? (
    <a className="hm-stat" href={href}>
      {body}
    </a>
  ) : (
    <div className="hm-stat">{body}</div>
  );
}
