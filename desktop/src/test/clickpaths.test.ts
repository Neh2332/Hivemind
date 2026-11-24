import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CaptionStrip } from "@/components/shell/CaptionStrip";
import { ApiClient, setApi } from "@/lib/api";
import { buildCommands } from "@/lib/commands";
import { queryClient } from "@/lib/queries";
import { shortcuts } from "@/lib/shortcuts";
import { useApp } from "@/store";
import { FIXTURES } from "./fixtures";

class FakeApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(_method: string, path: string): Promise<T> {
    const bare = path.split("?")[0];
    for (const [re, value] of FIXTURES) if (re.test(bare)) return structuredClone(value) as T;
    return {} as T;
  }
}

const CAPTION_BUTTON: Record<string, string> = {
  "Ctrl+K": "Command palette (Ctrl+K)",
  "Ctrl+Shift+P": "Command palette (Ctrl+K)",
  "Ctrl+O": "Switch workspace (Ctrl+O)",
};

beforeEach(() => {
  setApi(new FakeApi());
  useApp.setState({ slug: "demo", palette: null });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("click paths", () => {
  it("gives every keyboard shortcut a palette command or a caption strip button", () => {
    const withCommand = new Set(buildCommands().flatMap((c) => (c.keys ? [c.keys] : [])));
    const missing = shortcuts()
      .map((s) => s.keys)
      .filter((keys) => !withCommand.has(keys) && !(keys in CAPTION_BUTTON));
    expect(missing).toEqual([]);
  });

  it("keeps the allowlist to keys that still exist", () => {
    const keys = new Set(shortcuts().map((s) => s.keys));
    for (const k of Object.keys(CAPTION_BUTTON)) expect(keys.has(k), k).toBe(true);
  });

  it("has a caption strip button for each allowlisted key that opens the matching palette", () => {
    render(createElement(QueryClientProvider, { client: queryClient }, createElement(CaptionStrip)));
    fireEvent.click(screen.getByTitle(CAPTION_BUTTON["Ctrl+K"]));
    expect(useApp.getState().palette).toBe("commands");
    fireEvent.click(screen.getByTitle(CAPTION_BUTTON["Ctrl+O"]));
    expect(useApp.getState().palette).toBe("workspaces");
  });

  it("has a palette command for each section", () => {
    const titles = buildCommands().map((c) => c.title);
    for (const t of ["Go to Claude", "Go to Workspaces", "Go to Tasks", "Go to Dev tools", "Go to GitHub", "Go to Settings"]) {
      expect(titles.filter((x) => x === t), t).toHaveLength(1);
    }
  });

  it("has no palette command, title or shortcut left for the removed chat", () => {
    const cmds = buildCommands();
    const ids = cmds.map((c) => c.id);
    for (const id of ["claude.chat", "claude.terminal", "claude.find"]) expect(ids, id).not.toContain(id);
    for (const c of cmds) expect(c.title, c.id).not.toContain("Hive chat");
    for (const s of shortcuts()) expect(s.label, s.keys).not.toContain("Hive chat");
    expect(cmds.filter((c) => c.keys === "Ctrl+F")).toEqual([]);
    expect(shortcuts().filter((s) => s.keys === "Ctrl+F")).toEqual([]);
  });

  it("runs a section command to the section's first view", () => {
    useApp.setState({ view: "home" });
    buildCommands().find((c) => c.id === "section.dev")!.run();
    expect(useApp.getState().view).toBe("git");
  });

  it("keeps the panel, bell-free chrome and theme commands reachable from the palette", () => {
    const ids = buildCommands().map((c) => c.id);
    for (const id of ["panel.toggle", "panel.right", "panel.bottom", "panel.max", "theme.dark", "theme.light", "theme.system"]) expect(ids).toContain(id);
  });
});
