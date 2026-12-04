import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChanges } from "@/chat/changes";
import { draftOf, useDrafts } from "@/chat/drafts";
import type { ChatItem, ChatState } from "@/chat/types";
import { Sidebar } from "@/components/shell/Sidebar";
import { ApiClient, setApi } from "@/lib/api";
import { buildCommands } from "@/lib/commands";
import { useDialogs } from "@/lib/dialogs";
import { queryClient } from "@/lib/queries";
import { shortcuts } from "@/lib/shortcuts";
import type { TerminalInfo } from "@/lib/types";
import { useApp } from "@/store";
import { TerminalPanel } from "@/terminal/TerminalPanel";
import { VIEWS, viewMeta } from "@/views/registry";
import { GelatoOverview } from "@/views/gelato/GelatoOverview";
import { chatSetup, FakeApi as ChatFakeApi, snapshot } from "./chatharness";
import { FIXTURES, TOOLKIT_GELATO, TOOLKIT_GELATO_OFF } from "./fixtures";

vi.mock("@/terminal/XTermView", () => ({ XTermView: () => null }));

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

const shell = (id: string): TerminalInfo => ({ id, workspace: "demo", kind: "shell", title: "Shell", argv: ["sh"], rows: 24, cols: 80, created: 0, alive: true, exit_code: null, error: "", remote_control: false });

const CHAT_ROW = { id: "aaaaaaaa-1", started: "", updated: 0, first_prompt: "Tidy the sidebar", title: "", tasks: [], context_tokens: 0, total_tokens: 0, source: "transcript", chat_id: null };

class ChatPathsApi extends ChatFakeApi {
  armed = false;
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "GET" && path.endsWith("/terminals")) return [shell("sh1"), shell("sh2")] as T;
    if (method === "GET" && path.endsWith("/chats")) return { chats: [CHAT_ROW], last: null, running: null } as T;
    if (method === "GET" && path.endsWith("/resume") && this.armed) return { v: 1, state: "armed", due: Math.floor(Date.now() / 1000) + 3600, on: true, reason: "", text: "", updated: "", resets_at: 0 } as T;
    return super.request<T>(method, path, body);
  }
  last() {
    return this.posts[this.posts.length - 1];
  }
}

describe("chat click paths", () => {
  let chat: ChatPathsApi;
  const settle = (ms = 40) =>
    act(async () => {
      await new Promise((r) => setTimeout(r, ms));
    });
  const panel = async (items: ChatItem[] = [], state: Partial<ChatState> = {}) => {
    const view = render(createElement(QueryClientProvider, { client: queryClient }, createElement(TerminalPanel, { slug: "demo", visible: true })));
    await snapshot(items, state);
    await settle();
    return view;
  };
  const click = (name: string | RegExp, role: "button" | "menuitem" | "menuitemradio" | "radio" | "tab" = "button") => userEvent.click(screen.getByRole(role, { name }));
  const box = () => screen.getByRole("textbox", { name: "Message to Claude" }) as HTMLTextAreaElement;

  beforeEach(() => {
    chatSetup();
    chat = new ChatPathsApi();
    setApi(chat);
    useApp.setState({ slug: "demo", view: "chat", panelMode: "right", widths: {} });
    useDrafts.setState({ drafts: {} });
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("header: Chats, New chat, the More menu with Changes and Shells, Rename chat and Restart Claude all work by click", async () => {
    await panel([], { title: "Old name", state: "idle" });
    await click("Chats");
    await settle();
    expect(screen.getByRole("dialog")).toBeTruthy();
    await click("Close");
    await click("New chat");
    expect(chat.last()).toEqual({ path: "/api/ws/demo/chat/new", body: {} });
    useChanges.setState({ open: {}, at: null });
    await click("More");
    await click("Show changes", "menuitem");
    expect(screen.getByRole("complementary", { name: /Changes/ })).toBeTruthy();
    await click("More");
    await click("Hide changes", "menuitem");
    expect(screen.queryByRole("complementary", { name: /Changes/ })).toBeNull();
    await click("More");
    await click("Show shells (2)", "menuitem");
    await settle();
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    await click("More");
    await click("Rename chat", "menuitem");
    const dialog = screen.getByRole("dialog", { name: "Rename chat" });
    await userEvent.clear(within(dialog).getByRole("textbox", { name: "Chat name" }));
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Chat name" }), "New name");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(chat.last()).toEqual({ path: "/api/ws/demo/chat/rename", body: { title: "New name" } });
    await click("More");
    await click("Restart Claude", "menuitem");
    await settle();
    expect(chat.last()).toEqual({ path: "/api/ws/demo/chat/restart", body: {} });
  });

  it("shell drawer: the toggle, the tabs, the splitter and Hide all work by pointer", async () => {
    await panel([], { state: "idle" });
    const drawer = document.querySelector(".term-drawer") as HTMLElement;
    expect(drawer.hidden).toBe(true);
    await click("More");
    await click("Show shells (2)", "menuitem");
    expect(drawer.hidden).toBe(false);
    const [first, second] = screen.getAllByRole("tab");
    expect(second.getAttribute("aria-selected")).toBe("true");
    await userEvent.click(first);
    expect(first.getAttribute("aria-selected")).toBe("true");
    const bar = screen.getByRole("separator", { name: "Resize shells" });
    fireEvent.pointerDown(bar, { pointerId: 1, clientY: -240 });
    fireEvent.pointerMove(bar, { pointerId: 1, clientY: -320 });
    fireEvent.pointerUp(bar, { pointerId: 1 });
    expect(useApp.getState().widths["shell-drawer"]).toBe(320);
    fireEvent.doubleClick(bar);
    expect(useApp.getState().widths["shell-drawer"]).toBeUndefined();
    await click("Hide shells");
    expect(drawer.hidden).toBe(true);
  });

  it("Copy reply puts the reply on the clipboard", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await panel([{ id: "a1", kind: "assistant", text: "All done." }], { state: "idle" });
    await click("Copy reply");
    expect(writeText).toHaveBeenCalledWith("All done.");
  });

  it("queued messages: Steer now, Edit, Remove and Send now work by click", async () => {
    const queued = [{ id: "user:1", text: "first" }, { id: "user:2", text: "second" }, { id: "user:3", text: "third" }];
    await panel([], { state: "running", connected: true, queued });
    const list = screen.getByRole("region", { name: "Queued messages" });
    const item = (n: number) => within(within(list).getAllByRole("listitem")[n]);
    expect((item(0).getByRole("button", { name: "Send now" }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(item(0).getByRole("button", { name: "Steer now" }));
    expect(chat.last()).toEqual({ path: "/api/ws/demo/chat/unqueue", body: { id: "user:1", steer: true } });
    await userEvent.click(item(1).getByRole("button", { name: "Edit" }));
    expect(chat.last()).toEqual({ path: "/api/ws/demo/chat/unqueue", body: { id: "user:2" } });
    expect(draftOf("demo").text).toBe("second");
    await userEvent.click(item(2).getByRole("button", { name: "Remove" }));
    expect(chat.last()).toEqual({ path: "/api/ws/demo/chat/unqueue", body: { id: "user:3" } });
  });

  it("queued Send now works once Claude is idle", async () => {
    await panel([], { state: "idle", queued: [{ id: "user:1", text: "first" }] });
    await click("Send now");
    expect(chat.last()).toEqual({ path: "/api/ws/demo/chat/unqueue", body: { id: "user:1", send: true } });
  });

  it("banners: Retry, Force stop and the usage limit Cancel work by click", async () => {
    chat.armed = true;
    await panel([], { state: "error", error: "Claude crashed", force_stop: true });
    await click("Retry");
    expect(chat.last()).toEqual({ path: "/api/ws/demo/chat/retry", body: {} });
    await click("Force stop");
    expect(chat.last()).toEqual({ path: "/api/ws/demo/chat/interrupt", body: { force: true } });
    const banner = document.querySelector(".chat-banner.is-info") as HTMLElement;
    await userEvent.click(within(banner).getByRole("button", { name: "Cancel" }));
    expect(chat.last()?.path).toBe("/api/ws/demo/resume/cancel");
  });

  it("the Steer and Queue menu sends in either mode by click", async () => {
    await panel([], { state: "running", connected: true });
    fireEvent.change(box(), { target: { value: "turn left" } });
    await click("Send");
    await click(/^Steer/, "menuitemradio");
    expect(chat.last()).toEqual({ path: "/api/ws/demo/chat/send", body: { text: "turn left", mode: "steer" } });
    fireEvent.change(box(), { target: { value: "then right" } });
    await click("Send");
    await click(/^Queue/, "menuitemradio");
    expect(chat.last()).toEqual({ path: "/api/ws/demo/chat/send", body: { text: "then right", mode: "queue" } });
  });

  it("the model menu and the mode wheel change the chat by click", async () => {
    await panel([], { state: "idle", model: "sonnet", mode: "default" });
    await click("Model: Sonnet");
    await click("Opus", "menuitemradio");
    expect(chat.last()).toEqual({ path: "/api/ws/demo/chat/model", body: { model: "opus" } });
    await click("Mode: Default");
    await click("Plan", "radio");
    expect(chat.last()).toEqual({ path: "/api/ws/demo/chat/permission-mode", body: { mode: "plan" } });
  });

  it("Stop stops a running turn by click", async () => {
    await panel([], { state: "running", connected: true });
    await click("Stop");
    expect(chat.last()).toEqual({ path: "/api/ws/demo/chat/interrupt", body: {} });
  });

  it("Jump to latest appears when the log is scrolled up and takes the log to the end", async () => {
    await panel([{ id: "u1", kind: "user", text: "go" }], { state: "idle" });
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
    const log = screen.getByRole("log");
    Object.defineProperty(log, "scrollHeight", { configurable: true, value: 2000 });
    Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
    log.scrollTop = 0;
    fireEvent.scroll(log);
    const jump = screen.getByRole("button", { name: "Jump to latest" });
    expect(jump.className).toContain("chat-jump");
    await userEvent.click(jump);
    expect(log.scrollTop).toBe(2000);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  });
});
