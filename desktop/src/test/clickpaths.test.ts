import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Sidebar } from "@/components/shell/Sidebar";
import { ApiClient, setApi } from "@/lib/api";
import { buildCommands } from "@/lib/commands";
import { useDialogs } from "@/lib/dialogs";
import { queryClient } from "@/lib/queries";
import { shortcuts } from "@/lib/shortcuts";
import { useApp } from "@/store";
import { VIEWS, viewMeta } from "@/views/registry";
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

const SEARCH_BUTTON = ["Ctrl+K", "Ctrl+Shift+P"];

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
  it("gives every keyboard shortcut a palette command or the sidebar search button", () => {
    const withCommand = new Set(buildCommands().flatMap((c) => (c.keys ? [c.keys] : [])));
    const missing = shortcuts()
      .map((s) => s.keys)
      .filter((keys) => !withCommand.has(keys) && !SEARCH_BUTTON.includes(keys));
    expect(missing).toEqual([]);
  });

  it("keeps the allowlist to keys that still exist", () => {
    const keys = new Set(shortcuts().map((s) => s.keys));
    for (const k of SEARCH_BUTTON) expect(keys.has(k), k).toBe(true);
  });

  it("has a sidebar search button that opens the command palette", () => {
    render(createElement(QueryClientProvider, { client: queryClient }, createElement(Sidebar)));
    fireEvent.click(screen.getByRole("button", { name: /^Search anything/ }));
    expect(useApp.getState().palette).toBe("commands");
  });

  it("opens the workspace switcher from the Ctrl+O command", () => {
    void buildCommands().find((c) => c.keys === "Ctrl+O")!.run();
    expect(useApp.getState().palette).toBe("workspaces");
  });

  it("has one Go to command per view, titled with the view", () => {
    const go = buildCommands().filter((c) => c.id.startsWith("view."));
    expect(go.length).toBeGreaterThan(0);
    for (const c of go) expect(c.title).toBe(`Go to ${viewMeta(c.id.slice(5) as never).title}`);
    const titles = buildCommands().map((c) => c.title);
    for (const c of go) expect(titles.filter((t) => t === c.title), c.title).toHaveLength(1);
    expect(buildCommands().some((c) => c.id.startsWith("section."))).toBe(false);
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

  it("zoom, pane, motion and screen reader commands exist and run", () => {
    useApp.setState({ zoom: 1, motion: "system", screenReader: false });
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
    expect(buildCommands().some((c) => c.id.startsWith("glass."))).toBe(false);
  });

  it("has one Higher contrast command that toggles the setting and no theme or shade commands", () => {
    useApp.setState({ contrast: false });
    const cmd = () => buildCommands().find((c) => c.id === "contrast.toggle")!;
    expect(cmd().title).toBe("Higher contrast: turn on");
    void cmd().run();
    expect(useApp.getState().contrast).toBe(true);
    expect(cmd().title).toBe("Higher contrast: turn off");
    void cmd().run();
    expect(useApp.getState().contrast).toBe(false);
    expect(buildCommands().some((c) => c.id.startsWith("theme."))).toBe(false);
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

  it("keeps the panel, bell-free chrome and contrast command reachable from the palette", () => {
    const ids = buildCommands().map((c) => c.id);
    for (const id of ["panel.toggle", "panel.right", "panel.bottom", "panel.max", "contrast.toggle"]) expect(ids).toContain(id);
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
