import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyZoom, useAppearance } from "@/lib/appearance";
import { useToasts } from "@/lib/toast";
import { useApp } from "@/store";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), "utf8");

const webview = vi.hoisted(() => ({ setZoom: vi.fn(async (_z: number) => undefined) }));

vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: webview.setZoom }) }));

let reduced = false;
const listeners = new Set<() => void>();

function stubMedia() {
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return query.includes("prefers-reduced-motion") ? reduced : false;
    },
    media: query,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  }));
}

const root = document.documentElement;
const setTauri = (on: boolean) => {
  const w = window as unknown as Record<string, unknown>;
  if (on) w.__TAURI_INTERNALS__ = {};
  else delete w.__TAURI_INTERNALS__;
};

beforeEach(() => {
  reduced = false;
  listeners.clear();
  stubMedia();
  webview.setZoom.mockClear();
  useToasts.setState({ toasts: [] });
  useApp.setState({ motion: "system", glass: true, zoom: 1, themeNotice: false, themeId: "night" });
});

afterEach(() => {
  cleanup();
  setTauri(false);
  for (const key of ["motion", "glass", "preview"]) delete root.dataset[key];
  vi.unstubAllGlobals();
});

describe("useAppearance", () => {
  it("reduce motion sets data-motion", () => {
    useApp.setState({ motion: "reduce" });
    renderHook(() => useAppearance());
    expect(root.dataset.motion).toBe("reduce");
    act(() => useApp.getState().setMotion("full"));
    expect(root.dataset.motion).toBe("full");
  });

  it("system motion follows the media query and its changes", () => {
    renderHook(() => useAppearance());
    expect(root.dataset.motion).toBeUndefined();
    reduced = true;
    act(() => listeners.forEach((fn) => fn()));
    expect(root.dataset.motion).toBe("reduce");
    reduced = false;
    act(() => listeners.forEach((fn) => fn()));
    expect(root.dataset.motion).toBeUndefined();
  });

  it("glass off sets data-glass", () => {
    renderHook(() => useAppearance());
    expect(root.dataset.glass).toBeUndefined();
    act(() => useApp.getState().setGlass(false));
    expect(root.dataset.glass).toBe("off");
    act(() => useApp.getState().setGlass(true));
    expect(root.dataset.glass).toBeUndefined();
  });

  it("the preview keeps its own data-motion and data-glass", () => {
    root.dataset.preview = "1";
    root.dataset.motion = "reduce";
    root.dataset.glass = "off";
    useApp.setState({ motion: "full", glass: true });
    renderHook(() => useAppearance());
    expect(root.dataset.motion).toBe("reduce");
    expect(root.dataset.glass).toBe("off");
  });

  it("zoom calls setZoom inside Tauri and nothing in the browser", async () => {
    await applyZoom(1.5);
    expect(webview.setZoom).not.toHaveBeenCalled();
    setTauri(true);
    useApp.setState({ zoom: 1.2 });
    renderHook(() => useAppearance());
    await vi.waitFor(() => expect(webview.setZoom).toHaveBeenCalledWith(1.2));
    act(() => useApp.getState().setZoom(2));
    await vi.waitFor(() => expect(webview.setZoom).toHaveBeenLastCalledWith(2));
  });

  it("the theme notice toast shows once and Use Classic switches back", () => {
    useApp.setState({ themeNotice: true });
    const first = renderHook(() => useAppearance());
    first.rerender();
    renderHook(() => useAppearance());
    const toasts = useToasts.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({ kind: "info", title: "Hivemind now uses the Night theme", body: "Switch back any time in Settings, Appearance." });
    expect(useApp.getState().themeNotice).toBe(false);
    act(() => toasts[0].action!.run());
    expect(useApp.getState().themeId).toBe("hivemind");
  });
});

describe("startup files", () => {
  it("capabilities allow webview zoom and zoom hotkeys stay off", () => {
    const caps = JSON.parse(read("src-tauri", "capabilities", "default.json"));
    expect(caps.permissions).toContain("core:webview:allow-set-webview-zoom");
    const conf = JSON.parse(read("src-tauri", "tauri.conf.json"));
    for (const win of conf.app.windows) expect(win.zoomHotkeysEnabled ?? false).toBe(false);
  });

  it("tauri backgroundColor is the night ground", () => {
    const conf = JSON.parse(read("src-tauri", "tauri.conf.json"));
    const night = /\[data-theme="night"\]\s*\{[^}]*--bg:\s*(#[0-9a-f]{6})/i.exec(read("src", "styles", "hive-tokens.css"))![1];
    expect(conf.app.windows[0].backgroundColor.toLowerCase()).toBe(night.toLowerCase());
    expect(night.toLowerCase()).toBe("#0c0b0a");
  });

  it("index.html and preview.html start on the night theme", () => {
    for (const page of ["index.html", "preview.html"]) expect(read(page)).toMatch(/<html lang="en" data-theme="night">/);
  });
});
