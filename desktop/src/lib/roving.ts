import { type KeyboardEvent, type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";

export type RovingOrientation = "vertical" | "horizontal" | "grid";

export interface RovingOptions {
  orientation: RovingOrientation;
  selector: string;
  loop?: boolean;
}

const LINE_KEYS: Record<Exclude<RovingOrientation, "grid">, [string, string]> = {
  vertical: ["ArrowUp", "ArrowDown"],
  horizontal: ["ArrowLeft", "ArrowRight"],
};

function shift(i: number, by: number, count: number, loop: boolean): number {
  return loop ? (i + by + count) % count : Math.min(Math.max(i + by, 0), count - 1);
}

function columns(root: Element, items: HTMLElement[]): HTMLElement[][] {
  const byColumn = new Map<Element, HTMLElement[]>();
  for (const el of items) {
    let col: Element = el;
    while (col.parentElement && col.parentElement !== root) col = col.parentElement;
    byColumn.set(col, [...(byColumn.get(col) ?? []), el]);
  }
  return [...byColumn.values()];
}

export function nextIndex(root: Element, items: HTMLElement[], from: number, key: string, orientation: RovingOrientation, loop: boolean): number | null {
  if (key === "Home") return 0;
  if (key === "End") return items.length - 1;
  if (orientation !== "grid") {
    const [back, forward] = LINE_KEYS[orientation];
    if (key === back) return shift(from, -1, items.length, loop);
    if (key === forward) return shift(from, 1, items.length, loop);
    return null;
  }
  const cols = columns(root, items);
  const c = cols.findIndex((col) => col.includes(items[from]));
  const r = cols[c].indexOf(items[from]);
  if (key === "ArrowUp" || key === "ArrowDown") return items.indexOf(cols[c][shift(r, key === "ArrowUp" ? -1 : 1, cols[c].length, loop)]);
  if (key === "ArrowLeft" || key === "ArrowRight") {
    const col = cols[shift(c, key === "ArrowLeft" ? -1 : 1, cols.length, loop)];
    return items.indexOf(col[Math.min(r, col.length - 1)]);
  }
  return null;
}

const CURRENT = '[aria-current="true"], [aria-current="page"], [aria-selected="true"]';

export function useRoving(ref: RefObject<HTMLElement | null>, { orientation, selector, loop = true }: RovingOptions) {
  const active = useRef<HTMLElement | null>(null);
  const attached = useRef<{ root: HTMLElement; mark: () => void; off: () => void } | null>(null);

  const items = useCallback(
    () => (ref.current ? [...ref.current.querySelectorAll<HTMLElement>(selector)].filter((el) => !el.matches(":disabled")) : []),
    [ref, selector],
  );

  const mark = useCallback(() => {
    const all = items();
    if (!active.current || !all.includes(active.current)) active.current = all.find((el) => el.matches(CURRENT)) ?? all[0] ?? null;
    for (const el of all) el.tabIndex = el === active.current ? 0 : -1;
  }, [items]);

  useLayoutEffect(() => {
    const root = ref.current;
    if (attached.current?.root !== root || attached.current?.mark !== mark) {
      attached.current?.off();
      attached.current = null;
      if (root) {
        const onFocusIn = (e: FocusEvent) => {
          const el = e.target as HTMLElement;
          if (el === active.current || !items().includes(el)) return;
          active.current = el;
          mark();
        };
        const observer = new MutationObserver(mark);
        observer.observe(root, { childList: true, subtree: true });
        root.addEventListener("focusin", onFocusIn);
        attached.current = {
          root,
          mark,
          off: () => {
            observer.disconnect();
            root.removeEventListener("focusin", onFocusIn);
          },
        };
      }
    }
    mark();
  });

  useEffect(
    () => () => {
      attached.current?.off();
      attached.current = null;
    },
    [],
  );

  const focusIndex = useCallback(
    (i: number) => {
      const el = items()[i];
      if (!el) return;
      active.current = el;
      mark();
      el.focus();
    },
    [items, mark],
  );

  const onKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const all = items();
      const from = all.indexOf(e.target as HTMLElement);
      if (from < 0 || !ref.current) return;
      const to = nextIndex(ref.current, all, from, e.key, orientation, loop);
      if (to === null || to < 0) return;
      e.preventDefault();
      focusIndex(to);
    },
    [ref, items, orientation, loop, focusIndex],
  );

  return { onKeyDown, focusIndex };
}
