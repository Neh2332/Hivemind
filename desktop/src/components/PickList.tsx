import { type ReactNode, useRef } from "react";
import { useRoving } from "@/lib/roving";

export function PickList({ label, className = "", children }: { label: string; className?: string; children: ReactNode }) {
  const list = useRef<HTMLUListElement>(null);
  const { onKeyDown } = useRoving(list, { orientation: "vertical", selector: ":scope > li > .pick", loop: false });
  return (
    <ul ref={list} aria-label={label} className={`pick-list ${className}`} onKeyDown={onKeyDown}>
      {children}
    </ul>
  );
}
