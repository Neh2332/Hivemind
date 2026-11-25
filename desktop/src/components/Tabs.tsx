import { type KeyboardEvent, type ReactNode, useId, useRef } from "react";
import { nextIndex } from "@/lib/roving";

interface Props<T extends string> {
  label: string;
  tabs: [T, ReactNode][];
  value: T;
  onChange: (tab: T) => void;
  className: string;
  panelClassName?: string;
  children: ReactNode;
}

export function Tabs<T extends string>({ label, tabs, value, onChange, className, panelClassName, children }: Props<T>) {
  const base = useId();
  const list = useRef<HTMLDivElement>(null);
  const tabId = (t: T) => `${base}-tab-${t}`;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || !list.current) return;
    const items = [...list.current.querySelectorAll<HTMLElement>('[role="tab"]')];
    const from = items.indexOf(e.target as HTMLElement);
    if (from < 0) return;
    const to = nextIndex(list.current, items, from, e.key, "horizontal", true);
    if (to === null) return;
    e.preventDefault();
    items[to].focus();
    onChange(tabs[to][0]);
  };

  return (
    <>
      <div ref={list} role="tablist" aria-label={label} className={`hv-tabs ${className}`} onKeyDown={onKeyDown}>
        {tabs.map(([key, content]) => (
          <button
            key={key}
            id={tabId(key)}
            type="button"
            role="tab"
            aria-selected={key === value}
            aria-controls={`${base}-panel`}
            tabIndex={key === value ? 0 : -1}
            className={key === value ? "active" : ""}
            onClick={() => onChange(key)}
          >
            {content}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${base}-panel`} aria-labelledby={tabId(value)} className={panelClassName}>
        {children}
      </div>
    </>
  );
}
