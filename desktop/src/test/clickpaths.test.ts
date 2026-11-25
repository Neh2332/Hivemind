import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CaptionStrip } from "@/components/shell/CaptionStrip";
import { ApiClient, setApi } from "@/lib/api";
import { buildCommands } from "@/lib/commands";
import { useDialogs } from "@/lib/dialogs";
import { queryClient } from "@/lib/queries";
import { shortcuts } from "@/lib/shortcuts";
import { useToasts } from "@/lib/toast";
import { useApp } from "@/store";
import { VIEWS } from "@/views/registry";
import { GelatoOverview } from "@/views/gelato/GelatoOverview";
import { FIXTURES, TOOLKIT_GELATO, TOOLKIT_GELATO_OFF } from "./fixtures";

const posts: [string, unknown][] = [];

class FakeApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const bare = path.split("?")[0];
    if (method === "POST") posts.push([bare, body]);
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
  posts.length = 0;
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

  it("section commands are Go to Claude, Tasks, Team, Code, Workspaces, Settings", () => {
    const sections = buildCommands().filter((c) => c.id.startsWith("section."));
    expect(sections.map((c) => c.title)).toEqual(["Go to Claude", "Go to Tasks", "Go to Team", "Go to Code", "Go to Workspaces", "Go to Settings"]);
    const titles = buildCommands().map((c) => c.title);
    for (const c of sections) expect(titles.filter((t) => t === c.title), c.title).toHaveLength(1);
    expect(buildCommands().some((c) => c.id === "section.dev" || c.id === "section.github")).toBe(false);
  });

  it("section.code goes to git", () => {
    useApp.setState({ view: "home" });
    buildCommands().find((c) => c.id === "section.code")!.run();
    expect(useApp.getState().view).toBe("git");
  });

  it("every view has a palette command", () => {
    queryClient.setQueryData(["toolkit", "demo"], TOOLKIT_GELATO);
    const reached = new Set<string>();
    for (const c of buildCommands().filter((x) => x.group === "Navigate")) {
      useApp.setState({ view: "settings" });
      void c.run();
      reached.add(useApp.getState().view);
    }
    reached.add("settings");
    for (const v of VIEWS) expect(reached.has(v.id), v.id).toBe(true);
  });

  it("zoom, pane, motion, glass and screen reader commands exist and run", () => {
    useApp.setState({ zoom: 1, motion: "system", glass: true, screenReader: false });
    const cmd = (id: string) => buildCommands().find((c) => c.id === id)!;
    expect(cmd("zoom.in").keys).toBe("Ctrl+=");
    expect(cmd("zoom.out").keys).toBe("Ctrl+-");
    expect(cmd("zoom.reset").title).toBe("Reset zoom (100%)");
    void cmd("zoom.in").run();
    void cmd("zoom.in").run();
    expect(useApp.getState().zoom).toBe(1.2);
    void cmd("zoom.out").run();
    expect(useApp.getState().zoom).toBe(1.1);
    void cmd("zoom.reset").run();
    expect(useApp.getState().zoom).toBe(1);
    expect(cmd("pane.next")).toMatchObject({ title: "Move to the next pane", keys: "F6" });
    expect(cmd("pane.prev")).toMatchObject({ title: "Move to the previous pane", keys: "Shift+F6" });
    expect(cmd("a11y.screenReader").title).toBe("Terminal screen reader mode: turn on");
    void cmd("a11y.screenReader").run();
    expect(useApp.getState().screenReader).toBe(true);
    expect(cmd("a11y.screenReader").title).toBe("Terminal screen reader mode: turn off");
    expect([cmd("motion.system").title, cmd("motion.reduce").title, cmd("motion.full").title]).toEqual(["Motion: follow system", "Motion: reduce", "Motion: full"]);
    void cmd("motion.reduce").run();
    expect(useApp.getState().motion).toBe("reduce");
    void cmd("motion.full").run();
    expect(useApp.getState().motion).toBe("full");
    void cmd("motion.system").run();
    expect(useApp.getState().motion).toBe("system");
    expect([cmd("glass.on").title, cmd("glass.off").title]).toEqual(["Glass effects: on", "Glass effects: off"]);
    void cmd("glass.off").run();
    expect(useApp.getState().glass).toBe(false);
    void cmd("glass.on").run();
    expect(useApp.getState().glass).toBe(true);
  });

  it("Shade titles replace Theme titles", () => {
    const byId = new Map(buildCommands().map((c) => [c.id, c]));
    expect(byId.get("theme.dark")!.title).toBe("Shade: dark");
    expect(byId.get("theme.light")!.title).toBe("Shade: light");
    expect(byId.get("theme.system")!.title).toBe("Shade: follow system");
    expect(buildCommands().some((c) => /^Theme: (dark|light|follow system)$/.test(c.title))).toBe(false);
  });

  it("a Shade command under a hive theme says Shade applies to Classic", () => {
    useToasts.setState({ toasts: [] });
    useApp.setState({ themeId: "night", theme: "dark" });
    void buildCommands().find((c) => c.id === "theme.light")!.run();
    expect(useApp.getState().theme).toBe("light");
    expect(useToasts.getState().toasts.map((t) => [t.kind, t.title, t.body])).toEqual([["info", "Shade applies to the Classic theme", "Pick Classic in Settings, Appearance to use it."]]);
    useToasts.setState({ toasts: [] });
    useApp.setState({ themeId: "hivemind" });
    void buildCommands().find((c) => c.id === "theme.dark")!.run();
    expect(useToasts.getState().toasts).toEqual([]);
  });

  it("Keyboard shortcuts command exists", () => {
    expect(buildCommands().find((c) => c.id === "help.keys")).toMatchObject({ title: "Keyboard shortcuts", keys: "Ctrl+/" });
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

  it("keeps the panel, bell-free chrome and theme commands reachable from the palette", () => {
    const ids = buildCommands().map((c) => c.id);
    for (const id of ["panel.toggle", "panel.right", "panel.bottom", "panel.max", "theme.dark", "theme.light", "theme.system"]) expect(ids).toContain(id);
  });
});

describe("gelato click paths", () => {
  const ids = () => buildCommands().map((c) => c.id);

  it("offers gelato.refresh, gelato.ask and Go to Gelato once when the station is on", () => {
    queryClient.setQueryData(["toolkit", "demo"], TOOLKIT_GELATO);
    expect(ids()).toContain("gelato.refresh");
    expect(ids()).toContain("gelato.ask");
    expect(buildCommands().filter((c) => c.title === "Go to Gelato")).toHaveLength(1);
  });

  it("gelato.refresh posts all four areas", async () => {
    queryClient.setQueryData(["toolkit", "demo"], TOOLKIT_GELATO);
    await act(async () => {
      await buildCommands().find((c) => c.id === "gelato.refresh")!.run();
    });
    expect(posts).toEqual([["/api/ws/demo/gelato/refresh", { areas: ["orders", "setup", "inventory", "quotes"] }]]);
  });

  it("gelato.ask opens the gelato-ask dialog", () => {
    queryClient.setQueryData(["toolkit", "demo"], TOOLKIT_GELATO);
    useDialogs.setState({ named: null });
    void buildCommands().find((c) => c.id === "gelato.ask")!.run();
    expect(useDialogs.getState().named).toBe("gelato-ask");
    useDialogs.setState({ named: null });
  });

  it("the Overview has Refresh all and Ask Claude… buttons", async () => {
    queryClient.setQueryData(["toolkit", "demo"], TOOLKIT_GELATO);
    useApp.setState({ view: "gelato" });
    render(createElement(QueryClientProvider, { client: queryClient }, createElement(GelatoOverview)));
    expect(await screen.findByRole("button", { name: "Refresh all" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ask Claude…" })).toBeTruthy();
  });

  it.each([
    ["off", TOOLKIT_GELATO_OFF],
    ["not loaded", undefined],
  ])("has no gelato commands when the station is %s", (_name, toolkit) => {
    if (toolkit) queryClient.setQueryData(["toolkit", "demo"], toolkit);
    expect(ids().filter((id) => id.startsWith("gelato.") || id.includes("gelato"))).toEqual([]);
    expect(buildCommands().filter((c) => c.title === "Go to Gelato")).toEqual([]);
  });
});
