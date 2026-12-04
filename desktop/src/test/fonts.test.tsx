import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { useApp } from "@/store";
import { XTermView } from "@/terminal/XTermView";
import { SettingsView } from "@/views/SettingsView";
import { useTheme } from "../components/Workbench";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (...p: string[]) => readFileSync(join(SRC, ...p), "utf8");
const fontsCss = read("styles", "fonts.css");
const midnightCss = read("styles", "midnight.css");
const mainSrc = read("main.tsx");

const term = vi.hoisted(() => ({ last: null as { options: Record<string, unknown> } | null, fits: 0, changes: [] as unknown[] }));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    rows = 24;
    cols = 80;
    options: Record<string, unknown> = {};
    unicode = { activeVersion: "" };
    constructor(opts: Record<string, unknown>) {
      this.options = new Proxy(opts, {
        set(target, key, value) {
          if (target[key as string] === value) return true;
          if (key === "fontFamily") term.changes.push(value);
          target[key as string] = value;
          return true;
        },
      });
      term.last = this;
    }
    loadAddon() {}
    open() {}
    write() {}
    reset() {}
    onData() {
      return { dispose() {} };
    }
    onResize() {
      return { dispose() {} };
    }
    attachCustomKeyEventHandler() {}
    registerLinkProvider() {}
    attachCustomWheelEventHandler() {}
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
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));
vi.mock("@/views/scm/LinkGitHub", () => ({ LinkGitHub: () => null }));
vi.mock("@/views/AccountsSection", () => ({ AccountsSection: () => null }));
vi.mock("@/components/ConnectClaude", async (importOriginal) => ({ ...(await importOriginal<object>()), useClaudeStatus: () => ({ data: undefined }) }));

const style = () => document.documentElement.style;

beforeEach(() => {
  useApp.setState({ contrast: false, uiFont: "", codeFont: "" });
  setApi(new ApiClient({ port: 1, token: "t" }));
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
});

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("style");
  vi.unstubAllGlobals();
});

describe("font settings", () => {
  it("writes the variable, removes it when cleared and cuts values to 200 characters", () => {
    renderHook(() => useTheme());
    expect(style().getPropertyValue("--font-sans")).toBe("");
    act(() => useApp.getState().setUiFont("Inter, sans-serif"));
    act(() => useApp.getState().setCodeFont("Fira Code"));
    expect(style().getPropertyValue("--font-sans")).toBe("Inter, sans-serif");
    expect(style().getPropertyValue("--font-mono")).toBe("Fira Code");
    act(() => useApp.getState().setUiFont(""));
    act(() => useApp.getState().setCodeFont("   "));
    expect(style().getPropertyValue("--font-sans")).toBe("");
    expect(style().getPropertyValue("--font-mono")).toBe("");
    act(() => useApp.getState().setUiFont("a".repeat(300)));
    expect(useApp.getState().uiFont).toHaveLength(200);
    expect(style().getPropertyValue("--font-sans")).toHaveLength(200);
  });

  it("keeps the font when higher contrast changes", () => {
    renderHook(() => useTheme());
    act(() => useApp.getState().setCodeFont("Fira Code"));
    act(() => useApp.getState().setContrast(true));
    expect(style().getPropertyValue("--font-mono")).toBe("Fira Code");
  });

  it("edits and resets both fonts from the labelled settings inputs", () => {
    render(
      <QueryClientProvider client={queryClient}>
        <SettingsView />
      </QueryClientProvider>,
    );
    const ui = screen.getByLabelText("Interface font");
    fireEvent.change(ui, { target: { value: "Inter" } });
    expect(useApp.getState().uiFont).toBe("Inter");
    fireEvent.change(screen.getByLabelText("Code font"), { target: { value: "Fira" } });
    expect(useApp.getState().codeFont).toBe("Fira");
    const resets = screen.getAllByRole("button", { name: "Default" });
    fireEvent.click(resets[0]);
    fireEvent.click(resets[1]);
    expect(useApp.getState().uiFont).toBe("");
    expect(useApp.getState().codeFont).toBe("");
  });
});

describe("terminal font", () => {
  it("follows --font-mono and refits when it changes", async () => {
    vi.stubGlobal("WebSocket", class { static OPEN = 1; static CONNECTING = 0; readyState = 0; close() {} send() {} });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 100 });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 100 });
    render(<XTermView sessionId="s1" visible fontSize={13} />);
    const before = term.last!.options.fontFamily;
    expect(String(before)).toContain("Cascadia");
    const fits = term.fits;
    style().setProperty("--font-mono", "Fira Code");
    await act(async () => {
      await Promise.resolve();
    });
    expect(term.last!.options.fontFamily).toBe("Fira Code");
    expect(term.fits).toBeGreaterThan(fits);
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetWidth;
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetHeight;
  });

  it("reapplies the font and refits once document.fonts is ready", async () => {
    vi.stubGlobal("WebSocket", class { static OPEN = 1; static CONNECTING = 0; readyState = 0; close() {} send() {} });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 100 });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 100 });
    let release: () => void = () => {};
    Object.defineProperty(document, "fonts", { configurable: true, value: { ready: new Promise<void>((r) => (release = r)) } });
    render(<XTermView sessionId="s1" visible fontSize={13} />);
    style().setProperty("--font-mono", "Fira Code");
    await act(async () => {
      await Promise.resolve();
    });
    const fits = term.fits;
    term.changes.length = 0;
    await act(async () => {
      release();
      await Promise.resolve();
    });
    expect(term.changes).toEqual(["monospace", "Fira Code"]);
    expect(term.last!.options.fontFamily).toBe("Fira Code");
    expect(term.fits).toBeGreaterThan(fits);
    delete (document as unknown as Record<string, unknown>).fonts;
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetWidth;
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetHeight;
  });
});

describe("bundled fonts", () => {
  it("loads the five Midnight faces from local fontsource packages only", () => {
    const imports = [...fontsCss.matchAll(/@import "([^"]+)";/g)].map((m) => m[1]);
    expect(imports).toEqual([
      "@fontsource/inter/latin-400.css",
      "@fontsource/inter/latin-500.css",
      "@fontsource/inter/latin-600.css",
      "@fontsource/jetbrains-mono/latin-400.css",
      "@fontsource/instrument-serif/latin-400.css",
    ]);
    expect(fontsCss).not.toContain("@font-face");
    expect(fontsCss).not.toMatch(/https?:/);
  });

  it("ships no IBM Plex files or faces", () => {
    expect(fontsCss).not.toContain("IBM Plex");
    expect(existsSync(join(SRC, "assets", "fonts"))).toBe(false);
  });

  it("puts Inter, Instrument Serif and JetBrains Mono first in their stacks", () => {
    expect(midnightCss).toMatch(/--font-sans:\s*Inter,/);
    expect(midnightCss).toMatch(/--font-display:\s*Inter,/);
    expect(midnightCss).toMatch(/--font-serif:\s*"Instrument Serif",/);
    expect(midnightCss).toMatch(/--font-mono:\s*"JetBrains Mono",/);
  });

  it("imports fonts.css before the other styles", () => {
    expect(mainSrc.indexOf("./styles/fonts.css")).toBeGreaterThan(-1);
    expect(mainSrc.indexOf("./styles/fonts.css")).toBeLessThan(mainSrc.indexOf("./styles/midnight.css"));
  });
});
