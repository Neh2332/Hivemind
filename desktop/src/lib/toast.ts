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
}

interface ToastState {
  toasts: Toast[];
  push: (t: Omit<Toast, "id">, ms?: number) => void;
  dismiss: (id: number) => void;
}

let next = 1;

export const useToasts = create<ToastState>((set, get) => ({
  toasts: [],
  push: (t, ms = 4500) => {
    const id = next++;
    set({ toasts: [...get().toasts.slice(-4), { ...t, id }] });
    if (ms > 0) setTimeout(() => get().dismiss(id), ms);
  },
  dismiss: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}));

export const toast = (kind: ToastKind, title: string, body?: string, ms?: number, action?: Toast["action"]) =>
  useToasts.getState().push({ kind, title, body, ...(action ? { action } : {}) }, ms ?? (action ? 10_000 : kind === "error" ? 8000 : 4500));

export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.detail;
  if (e instanceof Error) return e.message;
  return String(e);
}

export async function run<T extends ActionResult | unknown>(
  fn: () => Promise<T>,
  opts: { success?: string; quiet?: boolean; invalidate?: readonly QueryKey[] } = {},
): Promise<T | undefined> {
  try {
    const res = await fn();
    const message = opts.success ?? (res && typeof res === "object" && "message" in res ? String((res as unknown as ActionResult).message) : "");
    if (message && !opts.quiet) toast("success", message);
    return res;
  } catch (e) {
    toast("error", "That didn't work", errorText(e));
    return undefined;
  } finally {
    for (const queryKey of opts.invalidate ?? []) void queryClient.invalidateQueries({ queryKey });
  }
}
