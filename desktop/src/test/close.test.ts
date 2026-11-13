import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installCloseGuard, setLeaveGuard } from "@/lib/leaveGuard";

type Handler = (event: { preventDefault: () => void }) => Promise<void>;

const win = vi.hoisted(() => ({ handler: null as null | ((e: { preventDefault: () => void }) => Promise<void>) }));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async (h: Handler) => {
      win.handler = h;
      return () => {
        win.handler = null;
      };
    },
  }),
}));

let off: (() => void) | null = null;

async function fire(): Promise<boolean> {
  const preventDefault = vi.fn();
  await win.handler!({ preventDefault });
  return preventDefault.mock.calls.length > 0;
}

beforeEach(async () => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  off = await installCloseGuard();
});

afterEach(() => {
  off?.();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe("installCloseGuard", () => {
  it("cancels the close when the guard says no", async () => {
    const clear = setLeaveGuard(async () => false);
    expect(await fire()).toBe(true);
    clear();
  });

  it("lets the close go when the guard says yes", async () => {
    const clear = setLeaveGuard(async () => true);
    expect(await fire()).toBe(false);
    clear();
  });

  it("lets the close go when there is no guard", async () => {
    expect(await fire()).toBe(false);
  });

  it("lets the close go when the guard throws", async () => {
    const clear = setLeaveGuard(async () => {
      throw new Error("broken");
    });
    expect(await fire()).toBe(false);
    clear();
  });

  it("does nothing outside Tauri", async () => {
    off?.();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    win.handler = null;
    off = await installCloseGuard();
    expect(win.handler).toBeNull();
  });
});
