import { useRef, type KeyboardEvent, type ReactNode } from "react";
import "./SegmentedControl.css";

export interface SegmentOption<T extends string> {
  value: T;
  label: ReactNode;
  count?: number;
}

interface Props<T extends string> {
  options: SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  compact?: boolean;
  yellow?: boolean;
  className?: string;
}

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

export function SegmentedControl<T extends string>({ options, value, onChange, label, compact, yellow, className }: Props<T>) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = Math.max(0, options.findIndex((o) => o.value === value));

  const onKeyDown = (e: KeyboardEvent, index: number) => {
    const step = STEP[e.key];
    if (!step && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const next = e.key === "Home" ? 0 : e.key === "End" ? options.length - 1 : (index + step + options.length) % options.length;
    refs.current[next]?.focus();
    onChange(options[next].value);
  };

  const classes = ["hm-seg", compact && "hm-seg--compact", yellow && "hm-seg--yellow", className].filter(Boolean).join(" ");

  return (
    <div role="tablist" aria-label={label} className={classes}>
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          ref={(el) => {
            refs.current[i] = el;
          }}
          aria-selected={o.value === value}
          tabIndex={i === selected ? 0 : -1}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => onKeyDown(e, i)}
        >
          {o.label}
          {o.count !== undefined && <span className="hm-seg-count">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}
