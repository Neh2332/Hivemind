import { act, cleanup, render, renderHook } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTheme } from "../components/Workbench";
import { DiffView } from "../components/DiffView";
import { applyCachedTheme, applyTheme, listThemes, themeVars } from "../lib/themes/catalog";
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

const others = listThemes().slice(1);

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
  it("lists Hivemind first and 37 unique entries", () => {
    const list = listThemes();
    expect(list[0]).toEqual({ id: "hivemind", name: "Hivemind" });
    expect(list).toHaveLength(37);
    expect(new Set(list.map((t) => t.id)).size).toBe(37);
    const names = others.map((t) => t.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  });

  it("returns null vars for Hivemind and unknown ids", () => {
    expect(themeVars("hivemind", true)).toBeNull();
    expect(themeVars("hivemind", false)).toBeNull();
    expect(themeVars("nope", true)).toBeNull();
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
