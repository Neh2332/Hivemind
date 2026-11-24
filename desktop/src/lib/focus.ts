import { type RefObject, useEffect } from "react";
import { type ViewId, useApp } from "@/store";

let wanted = false;

export function requestMainFocus(): void {
  wanted = true;
}

export function claimMainFocus(): boolean {
  const w = wanted;
  wanted = false;
  return w;
}

export function focusHeading(): void {
  (document.querySelector<HTMLElement>('h1[tabindex="-1"]') ?? document.getElementById("main"))?.focus();
}

export function useMainFocus(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (ref.current && claimMainFocus()) ref.current.focus();
  }, [ref]);
}

export function goToView(view: ViewId): void {
  requestMainFocus();
  const app = useApp.getState();
  if (app.view === view) {
    requestAnimationFrame(() => {
      if (claimMainFocus()) focusHeading();
    });
    return;
  }
  app.setView(view);
  if (useApp.getState().view !== view) claimMainFocus();
}
