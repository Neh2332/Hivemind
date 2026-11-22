import { act, cleanup, render, renderHook } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTheme } from "../components/Workbench";
import { DiffView } from "../components/DiffView";
import { applyCachedTheme, applyTheme, dataThemeFor, isDarkTheme, isHiveTheme, listThemes, prePaintTheme, themeVars } from "../lib/themes/catalog";
import { useApp } from "../store";
import { contrastRatio } from "../lib/themes/opencode/color";
import type { HexColor } from "../lib/themes/opencode/types";

const COLOUR = /^(#[0-9a-f]{6}|rgba\(\d+, \d+, \d+, [\d.]+\))$/;
const CONTRAST_EXCEPTIONS: Record<string, boolean[]> = {};

const MAPPED = [
  "--bg", "--bg-sunken", "--surface", "--surface-2", "--surface-3", "--hover", "--active",
  "--border", "--border-strong", "--text", "--text-2", "--muted",
  "--accent", "--accent-hover", "--accent-ink", "--accent-soft", "--focus",
  "--danger", "--success", "--warning", "--info",
  "--danger-soft", "--success-soft", "--warning-soft", "--info-soft",
  "--term-bg", "--hex-stroke", "--honey", "--honey-strong", "--honey-soft", "--honey-faint",
  "--diff-add-text", "--diff-del-text",
  ...["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"].flatMap((c) => [
    `--ansi-${c}`,
    `--ansi-bright-${c}`,
  ]),
  ...["comment", "keyword", "string", "primitive", "property", "constant", "type", "operator"].map(
    (s) => `--syntax-${s}`,
  ),
];

const others = listThemes().slice(4);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("style");
  document.documentElement.removeAttribute("data-theme");
  localStorage.clear();
  useApp.setState({ theme: "dark", themeId: "hivemind" });
});

function stubMedia(dark: boolean) {
  let listener: (() => void) | null = null;
  const media = {
    matches: dark,
    addEventListener: (_: string, cb: () => void) => {
      listener = cb;
    },
    removeEventListener: () => {
      listener = null;
    },
  };
  vi.stubGlobal("matchMedia", () => media);
  return (next: boolean) => {
    media.matches = next;
    listener?.();
  };
}

describe("theme catalog", () => {
  it("lists night, dusk, contrast and Classic first, then 36 unique palettes", () => {
    const list = listThemes();
    expect(list.slice(0, 4).map((t) => t.id)).toEqual(["night", "dusk", "contrast", "hivemind"]);
    expect(list[3]).toEqual({ id: "hivemind", name: "Classic" });
    expect(list).toHaveLength(40);
    expect(new Set(list.map((t) => t.id)).size).toBe(40);
    const names = others.map((t) => t.name);
    expect(others).toHaveLength(36);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  });

  it("returns null vars for hive ids, Classic and unknown ids", () => {
    for (const id of ["night", "dusk", "contrast", "hivemind", "nope"]) {
      expect(themeVars(id, true)).toBeNull();
      expect(themeVars(id, false)).toBeNull();
    }
  });

  it("maps a theme id and shade to a data-theme value", () => {
    expect(dataThemeFor("night", "light")).toBe("night");
    expect(dataThemeFor("dusk", "dark")).toBe("dusk");
    expect(dataThemeFor("contrast", "light")).toBe("contrast");
    expect(dataThemeFor("hivemind", "dark")).toBe("dark");
    expect(dataThemeFor("hivemind", "light")).toBe("light");
    expect(dataThemeFor("nord", "light")).toBe("light");
    expect(isHiveTheme("night")).toBe(true);
    expect(isHiveTheme("nord")).toBe(false);
  });

  it("picks the pre-paint data-theme from the saved state", () => {
    expect(prePaintTheme({ themeId: "night", theme: "light" }, true)).toBe("night");
    expect(prePaintTheme({ themeId: "dusk", theme: "dark" }, false)).toBe("dusk");
    expect(prePaintTheme({ themeId: "contrast", theme: "system" }, false)).toBe("contrast");
    expect(prePaintTheme({ themeId: "hivemind", theme: "light" }, true)).toBe("light");
    expect(prePaintTheme({ themeId: "hivemind", theme: "dark" }, false)).toBeUndefined();
    expect(prePaintTheme({ themeId: "nord", theme: "system" }, false)).toBe("light");
    expect(prePaintTheme({ theme: "system" }, true)).toBeUndefined();
    expect(prePaintTheme({ theme: "system" }, false)).toBe("light");
    expect(prePaintTheme(undefined, false)).toBeUndefined();
  });

  it("treats every data-theme except light as dark", () => {
    const root = document.documentElement;
    expect(isDarkTheme()).toBe(true);
    for (const value of ["dark", "night", "dusk", "contrast"]) {
      root.dataset.theme = value;
      expect(isDarkTheme()).toBe(true);
    }
    root.dataset.theme = "light";
    expect(isDarkTheme()).toBe(false);
  });

  it.each(["night", "dusk", "contrast"])("applyTheme with %s leaves no inline variables", (id) => {
    applyTheme("nord", true);
    expect(document.documentElement.style.length).toBeGreaterThan(0);
    applyTheme(id, true);
    expect(document.documentElement.style.length).toBe(0);
  });

  it("paints nothing from the cache when the saved theme is a hive theme", () => {
    applyTheme("nord", true);
    localStorage.setItem("hivemind.app", JSON.stringify({ state: { themeId: "night" } }));
    document.documentElement.removeAttribute("style");
    document.documentElement.dataset.theme = "night";
    applyCachedTheme();
    expect(document.documentElement.style.length).toBe(0);
  });

  it.each(others.map((t) => [t.id]))("%s sets every mapped variable in both schemes", (id) => {
    for (const dark of [true, false]) {
      const vars = themeVars(id, dark)!;
      for (const name of MAPPED) expect(vars[name], `${id} ${dark} ${name}`).toMatch(COLOUR);
      expect(vars["--shadow"]).toBeTruthy();
    }
  });

  it("keeps --text readable on --bg", () => {
    const failing: string[] = [];
    for (const { id } of others) {
      for (const dark of [true, false]) {
        const vars = themeVars(id, dark)!;
        const ratio = contrastRatio(vars["--text"] as HexColor, vars["--bg"] as HexColor);
        if (ratio < 4.5 && !CONTRAST_EXCEPTIONS[id]?.includes(dark)) {
          failing.push(`${id} ${dark ? "dark" : "light"} ${ratio.toFixed(2)}`);
        }
      }
    }
    expect(failing).toEqual([]);
  });

  it("applyTheme sets inline variables and Hivemind clears them", () => {
    const style = document.documentElement.style;
    applyTheme("nord", true);
    expect(style.getPropertyValue("--bg")).toBe(themeVars("nord", true)!["--bg"]);
    expect(JSON.parse(localStorage.getItem("hivemind.theme-vars")!)).toMatchObject({ id: "nord", dark: true });
    applyTheme("hivemind", true);
    expect(style.length).toBe(0);
  });

  it("applyTheme with an unknown id behaves like Hivemind", () => {
    applyTheme("nord", false);
    applyTheme("nope", false);
    expect(document.documentElement.style.length).toBe(0);
  });
});

describe("theme wiring", () => {
  const bg = () => document.documentElement.style.getPropertyValue("--bg");

  it("sets --bg for a chosen theme and clears it when switching back", () => {
    stubMedia(true);
    renderHook(() => useTheme());
    expect(bg()).toBe("");
    act(() => useApp.getState().setThemeId("nord"));
    expect(bg()).toBe(themeVars("nord", true)!["--bg"]);
    act(() => useApp.getState().setThemeId("hivemind"));
    expect(bg()).toBe("");
  });

  it("re-applies the other variant when the system scheme changes", () => {
    const change = stubMedia(true);
    useApp.setState({ theme: "system", themeId: "nord" });
    renderHook(() => useTheme());
    expect(bg()).toBe(themeVars("nord", true)!["--bg"]);
    act(() => change(false));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(bg()).toBe(themeVars("nord", false)!["--bg"]);
  });

  it("applies cached vars before render only when id and scheme match", () => {
    applyTheme("nord", true);
    const cached = document.documentElement.style.getPropertyValue("--bg");
    localStorage.setItem("hivemind.app", JSON.stringify({ state: { themeId: "nord" } }));
    document.documentElement.removeAttribute("style");
    document.documentElement.dataset.theme = "light";
    applyCachedTheme();
    expect(bg()).toBe("");
    delete document.documentElement.dataset.theme;
    localStorage.setItem("hivemind.app", JSON.stringify({ state: { themeId: "dracula" } }));
    applyCachedTheme();
    expect(bg()).toBe("");
    localStorage.setItem("hivemind.app", JSON.stringify({ state: { themeId: "nord" } }));
    applyCachedTheme();
    expect(bg()).toBe(cached);
  });

  it("sets data-theme to the hive id for hive themes and leaves the shade setting alone", () => {
    stubMedia(true);
    renderHook(() => useTheme());
    act(() => useApp.getState().setThemeId("dusk"));
    expect(document.documentElement.dataset.theme).toBe("dusk");
    act(() => useApp.getState().setTheme("light"));
    expect(document.documentElement.dataset.theme).toBe("dusk");
    act(() => useApp.getState().setThemeId("hivemind"));
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("ignores corrupt cache", () => {
    localStorage.setItem("hivemind.theme-vars", "{nope");
    expect(() => applyCachedTheme()).not.toThrow();
  });

  it("still renders add and del diff lines", () => {
    const { container } = render(createElement(DiffView, { diff: "@@ -1 +1 @@\n-old\n+new" }));
    expect(container.querySelector(".diff-line.add")).not.toBeNull();
    expect(container.querySelector(".diff-line.del")).not.toBeNull();
  });
});
