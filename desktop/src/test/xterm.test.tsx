import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { useFilesNav } from "@/lib/filesNav";
import { findFileLinks } from "@/terminal/fileLinks";
import { useApp } from "@/store";
import { XTermView } from "@/terminal/XTermView";

const term = vi.hoisted(() => ({
  writes: [] as string[],
  resets: 0,
  fits: 0,
  last: null as { options: Record<string, unknown>; buffer: { active: { type: string } }; wheel: ((e: WheelEvent) => boolean) | null } | null,
  keys: null as ((e: KeyboardEvent) => boolean) | null,
  provider: null as { provideLinks: (y: number, cb: (links?: { range: unknown; text: string; activate: () => void }[]) => void) => void } | null,
  webLink: null as ((e: unknown, uri: string) => void) | null,
  lines: [] as string[],
  sent: [] as string[],
}));
const openExternal = vi.hoisted(() => vi.fn());
vi.mock("@/lib/open", async (importOriginal) => ({ ...(await importOriginal<object>()), openExternal }));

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
    attachCustomKeyEventHandler(h: (e: KeyboardEvent) => boolean) {
      term.keys = h;
    }
    registerLinkProvider(p: NonNullable<typeof term.provider>) {
      term.provider = p;
    }
    buffer = {
      active: {
        type: "normal",
        getLine: (i: number) => {
          const text = term.lines[i];
          if (text === undefined) return undefined;
          const cells: { getChars: () => string; getWidth: () => number }[] = [];
          for (const ch of text) {
            const wide = ch.codePointAt(0)! > 0x2e80;
            cells.push({ getChars: () => ch, getWidth: () => (wide ? 2 : 1) });
            if (wide) cells.push({ getChars: () => "", getWidth: () => 0 });
          }
          return { translateToString: () => text, length: cells.length + 10, getCell: (x: number) => cells[x] };
        },
      },
    };
    wheel: ((e: WheelEvent) => boolean) | null = null;
    attachCustomWheelEventHandler(h: (e: WheelEvent) => boolean) {
      this.wheel = h;
    }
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
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {
      term.fits++;
    }
  },
}));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class { onContextLoss() {} dispose() {} } }));
vi.mock("@xterm/addon-unicode11", () => ({ Unicode11Addon: class {} }));
vi.mock("@xterm/addon-web-links", () => ({
  WebLinksAddon: class {
    constructor(h: (e: unknown, uri: string) => void) {
      term.webLink = h;
    }
  },
}));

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
  send(d: string) {
    term.sent.push(d);
  }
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
  term.fits = 0;
  term.keys = null;
  term.provider = null;
  term.webLink = null;
  term.lines = [];
  term.sent = [];
  openExternal.mockClear();
  useFilesNav.getState().clear();
  useApp.setState({ screenReader: false, zoom: 1 });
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
  document.documentElement.removeAttribute("data-contrast");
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
    document.documentElement.style.setProperty("--ansi-1", "#f87171");
    render(<XTermView sessionId="s1" visible fontSize={13} />);
    const theme = () => term.last!.options.theme as Record<string, string>;
    expect(theme().red).toBe("#f87171");
    expect(theme().green).toBeUndefined();
    await act(async () => {
      document.documentElement.style.setProperty("--ansi-1", "#123456");
      document.documentElement.style.setProperty("--ansi-14", "#abcdef");
      await Promise.resolve();
    });
    expect(theme().red).toBe("#123456");
    expect(theme().brightCyan).toBe("#abcdef");
  });

  it("screenReaderMode follows the store", async () => {
    useApp.setState({ screenReader: true });
    render(<XTermView sessionId="s1" visible fontSize={13} />);
    expect(term.last!.options.screenReaderMode).toBe(true);
    act(() => useApp.getState().setScreenReader(false));
    expect(term.last!.options.screenReaderMode).toBe(false);
    act(() => useApp.getState().setScreenReader(true));
    expect(term.last!.options.screenReaderMode).toBe(true);
  });

  it("minimumContrastRatio is 4.5, or 7 with higher contrast", async () => {
    document.documentElement.removeAttribute("data-contrast");
    render(<XTermView sessionId="s1" visible fontSize={13} />);
    expect(term.last!.options.minimumContrastRatio).toBe(4.5);
    await act(async () => {
      document.documentElement.setAttribute("data-contrast", "more");
      await Promise.resolve();
    });
    expect(term.last!.options.minimumContrastRatio).toBe(7);
    await act(async () => {
      document.documentElement.removeAttribute("data-contrast");
      await Promise.resolve();
    });
    expect(term.last!.options.minimumContrastRatio).toBe(4.5);
  });

  it("starts at 7 when higher contrast is already on", () => {
    document.documentElement.setAttribute("data-contrast", "more");
    render(<XTermView sessionId="s1" visible fontSize={13} />);
    expect(term.last!.options.minimumContrastRatio).toBe(7);
  });

  it("reads the background, foreground, cursor and selection from the --term variables", () => {
    const style = document.documentElement.style;
    style.setProperty("--term-bg", "#121110");
    style.setProperty("--term-fg", "#f2ede4");
    style.setProperty("--term-cursor", "#facc15");
    style.setProperty("--term-cursor-text", "#060708");
    style.setProperty("--term-selection", "#3a3412");
    render(<XTermView sessionId="s1" visible fontSize={13} />);
    const theme = term.last!.options.theme as Record<string, string>;
    expect(theme.background).toBe("#121110");
    expect(theme.foreground).toBe("#f2ede4");
    expect(theme.cursor).toBe("#facc15");
    expect(theme.cursorAccent).toBe("#060708");
    expect(theme.selectionBackground).toBe("#3a3412");
  });

  it("terminal wrapper names the F6 hint", () => {
    const { container } = render(<XTermView sessionId="s1" visible fontSize={13} />);
    const host = container.querySelector(".xterm-host") as HTMLElement;
    const id = host.getAttribute("aria-describedby");
    expect(id).toBeTruthy();
    const hint = document.getElementById(id!) as HTMLElement;
    expect(hint.textContent).toBe("Press F6 to move to the next pane. Press Ctrl+K for commands.");
    expect(hint.className).toContain("sr-only");
  });

  it("marks the terminal as a two-dimensional scroll surface", () => {
    const { container } = render(<XTermView sessionId="s1" visible fontSize={13} />);
    expect(container.querySelector(".xterm-host")!.hasAttribute("data-scroll-2d")).toBe(true);
  });

  it("never turns the mouse wheel into arrow keys on the alternate screen", () => {
    render(<XTermView sessionId="s1" visible fontSize={13} />);
    const wheel = () => term.last!.wheel!(new WheelEvent("wheel", { deltaY: -100 }));
    expect(wheel()).toBe(true);
    term.last!.buffer.active.type = "alternate";
    expect(wheel()).toBe(false);
  });

  it("fit runs when zoom changes", () => {
    size = 100;
    render(<XTermView sessionId="s1" visible fontSize={13} />);
    const before = term.fits;
    act(() => useApp.getState().setZoom(1.5));
    expect(term.fits).toBeGreaterThan(before);
    const after = term.fits;
    act(() => useApp.getState().setZoom(1.5));
    expect(term.fits).toBe(after);
  });

  it("sets the Ghostty look: bar cursor, blink, 10,000 lines of scrollback and tall rows", () => {
    render(<XTermView sessionId="s1" visible fontSize={13} />);
    const o = term.last!.options;
    expect(o.cursorStyle).toBe("bar");
    expect(o.cursorBlink).toBe(true);
    expect(o.scrollback).toBe(10000);
    expect(o.lineHeight).toBe(1.75);
    expect(o.fontSize).toBe(13);
  });

  it("sends the size over the socket when the container is resized", async () => {
    size = 100;
    render(<XTermView sessionId="s1" visible fontSize={13} />);
    FakeSocket.instances[0].onopen?.();
    await act(async () => {
      roCallback?.();
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(term.sent.map((s) => JSON.parse(s))).toContainEqual({ t: "r", rows: 24, cols: 80 });
  });

  describe("keys", () => {
    const key = (init: KeyboardEventInit) => new KeyboardEvent("keydown", { key: "Enter", cancelable: true, ...init });

    it("Shift+Enter sends a newline and is not handled by xterm", () => {
      render(<XTermView sessionId="s1" visible fontSize={13} />);
      const e = key({ shiftKey: true });
      expect(term.keys!(e)).toBe(false);
      expect(e.defaultPrevented).toBe(true);
      expect(term.sent.map((s) => JSON.parse(s))).toEqual([{ t: "i", d: "\n" }]);
    });

    it("Shift+Enter during IME composition is left to xterm", () => {
      render(<XTermView sessionId="s1" visible fontSize={13} />);
      expect(term.keys!(key({ shiftKey: true, isComposing: true }))).toBe(true);
      expect(term.sent).toEqual([]);
    });

    it("plain Enter, Ctrl+Enter and Alt+Shift+Enter are left to xterm", () => {
      render(<XTermView sessionId="s1" visible fontSize={13} />);
      expect(term.keys!(key({}))).toBe(true);
      expect(term.keys!(key({ ctrlKey: true }))).toBe(true);
      expect(term.keys!(key({ shiftKey: true, altKey: true }))).toBe(true);
      expect(term.keys!(key({ shiftKey: true, ctrlKey: true }))).toBe(true);
      expect(term.sent).toEqual([]);
    });
  });

  describe("links", () => {
    const provide = (line: string) => {
      term.lines = [line];
      let out: { range: unknown; text: string; activate: () => void }[] | undefined;
      term.provider!.provideLinks(1, (l) => (out = l));
      return out;
    };

    it("opens a file path with a line in the Workspace viewer", () => {
      render(<XTermView sessionId="s1" visible fontSize={13} />);
      const links = provide("edited src/app.ts:42 just now")!;
      expect(links).toHaveLength(1);
      expect(links[0].text).toBe("src/app.ts:42");
      expect(links[0].range).toEqual({ start: { x: 8, y: 1 }, end: { x: 20, y: 1 } });
      links[0].activate();
      expect(useFilesNav.getState().path).toBe("src/app.ts");
      expect(useFilesNav.getState().line).toBe(42);
      expect(useApp.getState().view).toBe("files");
    });

    it("maps link columns through wide characters", () => {
      render(<XTermView sessionId="s1" visible fontSize={13} />);
      const links = provide("日本 src/app.ts:4")!;
      expect(links).toHaveLength(1);
      expect(links[0].text).toBe("src/app.ts:4");
      expect(links[0].range).toEqual({ start: { x: 6, y: 1 }, end: { x: 17, y: 1 } });
    });

    it("drops the column and a leading ./", () => {
      render(<XTermView sessionId="s1" visible fontSize={13} />);
      provide("./docs/x.md:12:3")![0].activate();
      expect(useFilesNav.getState().path).toBe("docs/x.md");
      expect(useFilesNav.getState().line).toBe(12);
    });

    it("opens a path without a line", () => {
      render(<XTermView sessionId="s1" visible fontSize={13} />);
      provide("see README.md.")![0].activate();
      expect(useFilesNav.getState().path).toBe("README.md");
      expect(useFilesNav.getState().line).toBeNull();
    });

    it("offers nothing on a line without paths", () => {
      render(<XTermView sessionId="s1" visible fontSize={13} />);
      expect(provide("nothing to see, v1.2 done")).toBeUndefined();
      term.lines = [];
      let called = false;
      term.provider!.provideLinks(5, (l) => {
        called = true;
        expect(l).toBeUndefined();
      });
      expect(called).toBe(true);
    });

    it("sends URLs to openExternal", () => {
      render(<XTermView sessionId="s1" visible fontSize={13} />);
      term.webLink!(new MouseEvent("click"), "https://example.com/a");
      expect(openExternal).toHaveBeenCalledWith("https://example.com/a");
    });
  });
});

describe("findFileLinks", () => {
  const texts = (s: string) => findFileLinks(s).map((l) => s.slice(l.start, l.start + l.length));

  it("finds relative paths with an extension", () => {
    expect(texts("a src/app.ts, desktop/src/terminal/XTermView.tsx:7 and ./docs/x.md:12:3")).toEqual([
      "src/app.ts",
      "desktop/src/terminal/XTermView.tsx:7",
      "./docs/x.md:12:3",
    ]);
  });

  it("skips URLs, absolute paths, parent paths, versions and extensionless words", () => {
    expect(texts("https://example.com/a/b.html")).toEqual([]);
    expect(texts("/etc/passwd.conf")).toEqual([]);
    expect(texts("C:\\Users\\me\\a.txt")).toEqual([]);
    expect(texts("../secret/key.pem")).toEqual([]);
    expect(texts("version 1.2.3 and e.g. this")).toEqual([]);
    expect(texts("src/app")).toEqual([]);
    expect(texts("user@example.com")).toEqual([]);
  });

  it("skips bare names without a path or a known source extension", () => {
    expect(texts("runs on Node.js and anthropic.com")).toEqual([]);
    expect(texts("src/app.py:12")).toEqual(["src/app.py:12"]);
    expect(texts("see README.md")).toEqual(["README.md"]);
    expect(texts("x/y.com")).toEqual(["x/y.com"]);
  });

  it("scans a long line quickly", () => {
    const t0 = performance.now();
    findFileLinks("a/".repeat(5000) + "-".repeat(5000));
    expect(performance.now() - t0).toBeLessThan(200);
  });
});
