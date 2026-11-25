import { useCallback, useEffect, useRef } from "react";

type Close = () => void;

const stack: Close[] = [];
let pressed: EventTarget | null = null;

if (typeof document !== "undefined") {
  document.addEventListener(
    "pointerdown",
    (e) => {
      pressed = e.target;
    },
    true,
  );
}

function onKey(e: KeyboardEvent) {
  if (e.key !== "Escape" || !stack.length) return;
  e.preventDefault();
  e.stopPropagation();
  stack[stack.length - 1]();
}

export function pushOverlay(close: Close) {
  if (!stack.length) window.addEventListener("keydown", onKey, true);
  stack.push(close);
}

export function popOverlay(close: Close) {
  const i = stack.lastIndexOf(close);
  if (i >= 0) stack.splice(i, 1);
  if (!stack.length) window.removeEventListener("keydown", onKey, true);
}

export function isTop(close: Close) {
  return stack.length > 0 && stack[stack.length - 1] === close;
}

export function backdropClicked(e: { target: EventTarget; currentTarget: EventTarget }) {
  return e.target === e.currentTarget && pressed === e.currentTarget;
}

export function useOverlay(active: boolean, onEscape: Close): Close {
  const latest = useRef(onEscape);
  latest.current = onEscape;
  const close = useCallback(() => latest.current(), []);
  useEffect(() => {
    if (!active) return;
    pushOverlay(close);
    return () => popOverlay(close);
  }, [active, close]);
  return close;
}

export function useOpener(active: boolean) {
  const opener = useRef<Element | null>(null);
  if (!active) opener.current = null;
  else if (!opener.current && typeof document !== "undefined") opener.current = document.activeElement;
  return opener;
}

export function restoreFocus(prev: Element | null) {
  const now = document.activeElement;
  if (now && now !== document.body && now.isConnected) return;
  const target = prev instanceof HTMLElement && prev.isConnected ? prev : document.getElementById("main");
  target?.focus();
}
