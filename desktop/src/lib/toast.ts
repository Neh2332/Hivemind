import type { QueryKey } from "@tanstack/react-query";
import { create } from "zustand";
import { ApiError } from "./api";
import { queryClient } from "./queries";
import type { ActionResult } from "./types";

export type ToastKind = "info" | "success" | "error" | "warning";

export interface Toast {
  id: number;
  kind: ToastKind;
  title: string;
  body?: string;
  action?: { label: string; run: () => void };
  sticky?: boolean;
}

interface ToastState {
  toasts: Toast[];
  push: (t: Omit<Toast, "id" | "sticky">, ms?: number) => void;
  dismiss: (id: number) => void;
}

export const TOAST_MS = 6000;
export const MAX_TOASTS = 5;
export const NETWORK_ERROR = "Hivemind's server isn't answering. It restarts on its own; try again in a few seconds.";

interface Timer {
  left: number;
  started: number;
  handle?: ReturnType<typeof setTimeout>;
  holds: Set<string>;
}

const timers = new Map<number, Timer>();
let next = 1;

function startTimer(id: number) {
  const t = timers.get(id);
  if (!t || t.holds.size || t.handle) return;
  t.started = Date.now();
  t.handle = setTimeout(() => useToasts.getState().dismiss(id), t.left);
}

function stopTimer(id: number) {
  const t = timers.get(id);
  if (t?.handle) clearTimeout(t.handle);
  timers.delete(id);
}

function trim(list: Toast[]): Toast[] {
  const out = [...list];
  while (out.length > MAX_TOASTS) {
    const timed = out.findIndex((t) => !t.sticky);
    const [gone] = out.splice(timed >= 0 ? timed : 0, 1);
    stopTimer(gone.id);
  }
  return out;
}

export function holdToast(id: number, reason: "hover" | "focus", held: boolean) {
  const t = timers.get(id);
  if (!t) return;
  if (held) {
    if (t.handle) {
      clearTimeout(t.handle);
      t.handle = undefined;
      t.left = Math.max(0, t.left - (Date.now() - t.started));
    }
    t.holds.add(reason);
  } else {
    t.holds.delete(reason);
    startTimer(id);
  }
}

export const useToasts = create<ToastState>((set, get) => ({
  toasts: [],
  push: (t, ms = TOAST_MS) => {
    const id = next++;
    const sticky = ms <= 0;
    if (!sticky) timers.set(id, { left: ms, started: 0, holds: new Set() });
    set({ toasts: trim([...get().toasts, { ...t, id, sticky }]) });
    startTimer(id);
  },
  dismiss: (id) => {
    stopTimer(id);
    set({ toasts: get().toasts.filter((t) => t.id !== id) });
  },
}));

export const toast = (kind: ToastKind, title: string, body?: string, ms?: number, action?: Toast["action"]) =>
  useToasts.getState().push({ kind, title, body, ...(action ? { action } : {}) }, ms === 0 || action || kind === "error" ? 0 : TOAST_MS);

export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.status === 0 ? NETWORK_ERROR : e.detail;
  if (e instanceof TypeError && /fetch|network/i.test(e.message)) return NETWORK_ERROR;
  if (e instanceof Error) return e.message;
  return String(e);
}

export async function run<T extends ActionResult | unknown>(
  fn: () => Promise<T>,
  opts: { success?: string; failed?: string; quiet?: boolean; invalidate?: readonly QueryKey[] } = {},
): Promise<T | undefined> {
  try {
    const res = await fn();
    const message = opts.success ?? (res && typeof res === "object" && "message" in res ? String((res as unknown as ActionResult).message) : "");
    if (message && !opts.quiet) toast("success", message);
    return res;
  } catch (e) {
    toast("error", opts.failed ?? "That didn't work", errorText(e));
    return undefined;
  } finally {
    for (const queryKey of opts.invalidate ?? []) void queryClient.invalidateQueries({ queryKey });
  }
}
