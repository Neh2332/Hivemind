import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { XTermView } from "@/terminal/XTermView";

const term = vi.hoisted(() => ({ writes: [] as string[], resets: 0, last: null as { options: Record<string, unknown> } | null }));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    rows = 24;
    cols = 80;
    options: Record<string, unknown> = {};
    unicode = { activeVersion: "" };
    constructor(opts: Record<string, unknown>) {
      this.options = opts;
      term.last = this;
    }
    loadAddon() {}
    open() {}
    write(d: string) {
      term.writes.push(d);
    }
    reset() {
      term.resets++;
    }
    onData() {
      return { dispose() {} };
    }
    onResize() {
      return { dispose() {} };
    }
    attachCustomKeyEventHandler() {}
    hasSelection() {
      return false;
    }
    getSelection() {
      return "";
    }
    clearSelection() {}
    paste() {}
    clear() {}
    focus() {}
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class { onContextLoss() {} dispose() {} } }));
vi.mock("@xterm/addon-unicode11", () => ({ Unicode11Addon: class {} }));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeSocket[] = [];
  readyState = 1;
  closeCalls = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send() {}
  close() {
    this.closeCalls++;
    this.readyState = 3;
    this.onclose?.({ code: 1006 });
  }
  deliver(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

let roCallback: (() => void) | null = null;
let size = 0;

beforeEach(() => {
  vi.useFakeTimers();
  term.writes = [];
  term.resets = 0;
  FakeSocket.instances = [];
  size = 0;
  roCallback = null;
  setApi(new ApiClient({ port: 1, token: "t" }));
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: () => void) {
        roCallback = cb;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
    cb();
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => size });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => size });
});

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("style");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetWidth;
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetHeight;
});

describe("XTermView", () => {
  it("drops output while unsized and reconnects for a fresh replay once it has a size", async () => {
    render(<XTermView sessionId="s1" visible fontSize={13} />);
    const first = FakeSocket.instances[0];
    first.onopen?.();
    first.deliver({ t: "replay", d: "OLD SCREEN", info: { alive: true } });
    for (let i = 0; i < 500; i++) first.deliver({ t: "o", d: `line ${i}\r\n` });
    expect(term.writes).toEqual([]);

    size = 100;
    await act(async () => {
      roCallback?.();
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(first.closeCalls).toBe(1);
    expect(FakeSocket.instances.length).toBe(2);

    FakeSocket.instances[1].deliver({ t: "replay", d: "NEW SCREEN", info: { alive: false } });
    expect(term.writes).toEqual(["NEW SCREEN"]);
  });

  it("does not reconnect when nothing was dropped", async () => {
    size = 100;
    render(<XTermView sessionId="s1" visible fontSize={13} />);
    const first = FakeSocket.instances[0];
    await act(async () => {
      first.onopen?.();
      first.deliver({ t: "replay", d: "SCREEN", info: { alive: false } });
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(first.closeCalls).toBe(0);
    expect(FakeSocket.instances.length).toBe(1);
    expect(term.writes).toEqual(["SCREEN"]);
  });

  it("takes ANSI colours from the theme variables and follows style changes", async () => {
    render(<XTermView sessionId="s1" visible fontSize={13} />);
    const theme = () => term.last!.options.theme as Record<string, string>;
    expect(theme().red).toBe("#f2615e");
    await act(async () => {
      document.documentElement.style.setProperty("--ansi-red", "#123456");
      document.documentElement.style.setProperty("--ansi-bright-cyan", "#abcdef");
      await Promise.resolve();
    });
    expect(theme().red).toBe("#123456");
    expect(theme().brightCyan).toBe("#abcdef");
  });
});
