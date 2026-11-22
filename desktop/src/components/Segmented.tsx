import { useRef, type KeyboardEvent, type ReactNode } from "react";

interface Props<T extends string> {
  options: { value: T; label: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
  label?: string;
}

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

export function Segmented<T extends string>({ options, value, onChange, className, label }: Props<T>) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = Math.max(0, options.findIndex((o) => o.value === value));

  const onKeyDown = (e: KeyboardEvent, index: number) => {
    const step = STEP[e.key];
    if (!step) return;
    e.preventDefault();
    const next = (index + step + options.length) % options.length;
    refs.current[next]?.focus();
    onChange(options[next].value);
  };

  return (
    <div role="group" aria-label={label} className={className ? `hv-seg ${className}` : "hv-seg"}>
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          ref={(el) => {
            refs.current[i] = el;
          }}
          aria-pressed={o.value === value}
          tabIndex={i === selected ? 0 : -1}
          className={o.value === value ? "active" : undefined}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => onKeyDown(e, i)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
