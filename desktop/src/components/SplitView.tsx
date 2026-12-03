import { useRef, useState } from "react";
import { useApp } from "@/store";
import "./SplitView.css";

interface Props {
  id: string;
  className?: string;
  defaultWidth?: number;
  min?: number;
  end?: boolean;
  hidden?: boolean;
  label?: string;
  children: React.ReactNode;
}

const KEEP_MAIN = 280;

export function SplitView({ id, className = "split", defaultWidth = 360, min = 200, end, hidden, label = "Resize the list. Arrow keys move it, Home and End go to the ends, Enter resets.", children }: Props) {
  const stored = useApp((s) => s.widths[id]);
  const setWidth = useApp((s) => s.setWidth);
  const box = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const width = Math.max(min, stored ?? defaultWidth);

  const limit = () => Math.max(min, (box.current?.clientWidth || 1200) - KEEP_MAIN);
  const apply = (w: number) => setWidth(id, Math.min(limit(), Math.max(min, w)));
  const reset = () => useApp.setState((s) => ({ widths: Object.fromEntries(Object.entries(s.widths).filter(([k]) => k !== id)) }));

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDragging(true);
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || !box.current) return;
    const rect = box.current.getBoundingClientRect();
    apply(end ? rect.right - e.clientX : e.clientX - rect.left);
  };
  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    setDragging(false);
  };
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16;
    const dir = end ? -1 : 1;
    if (e.key === "ArrowLeft") apply(width - dir * step);
    else if (e.key === "ArrowRight") apply(width + dir * step);
    else if (e.key === "Home") apply(min);
    else if (e.key === "End") apply(limit());
    else if (e.key === "Enter") reset();
    else return;
    e.preventDefault();
  };

  const max = limit();
  const col = `min(${width}px, calc(100% - ${KEEP_MAIN}px))`;
  if (hidden) {
    return (
      <div ref={box} className={`${className} split-resizable`} style={{ gridTemplateColumns: "minmax(0, 1fr)" }}>
        {children}
        {null}
      </div>
    );
  }
  return (
    <div ref={box} className={`${className} split-resizable`} style={{ gridTemplateColumns: end ? `minmax(0, 1fr) ${col}` : `${col} minmax(0, 1fr)` }}>
      {children}
      <div
        className={`col-resizer ${dragging ? "dragging" : ""}`}
        style={{ left: end ? `calc(100% - ${col} - 3px)` : `calc(${col} - 3px)` }}
        role="separator"
        aria-orientation="vertical"
        aria-label={label}
        aria-valuenow={Math.min(width, max)}
        aria-valuemin={min}
        aria-valuemax={max}
        tabIndex={0}
        title="Drag to resize, double-click or Enter to reset"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onKeyDown={onKey}
        onDoubleClick={reset}
      />
    </div>
  );
}
