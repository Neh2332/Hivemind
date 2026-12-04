import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { useChanges } from "@/chat/changes";
import { draftOf, useDrafts } from "@/chat/drafts";
import { useChat } from "@/chat/store";
import { emit } from "@/lib/bus";
import { buildCommands } from "@/lib/commands";
import * as dialogs from "@/lib/dialogs";
import { queryClient } from "@/lib/queries";
import type { TerminalInfo } from "@/lib/types";
import { useApp } from "@/store";
import { TerminalPanel } from "@/terminal/TerminalPanel";
import { axeViolations } from "./a11y";

const seen = vi.hoisted(() => ({ xterm: [] as { id: string; visible: boolean }[], focused: [] as string[], exit: {} as Record<string, (code: number) => void> }));

vi.mock("@/terminal/XTermView", async () => {
  const { forwardRef, useImperativeHandle } = await import("react");
  return {
    XTermView: forwardRef<{ focus: () => void; clear: () => void }, { sessionId: string; visible: boolean; onExit: (code: number) => void }>((p, ref) => {
      seen.xterm.push({ id: p.sessionId, visible: p.visible });
      seen.exit[p.sessionId] = p.onExit;
      useImperativeHandle(ref, () => ({ focus: () => void seen.focused.push(p.sessionId), clear: () => {} }));
      return null;
    }),
  };
});

const info = (id: string, alive: boolean, kind: TerminalInfo["kind"] = "manager"): TerminalInfo => ({
  id,
  workspace: "demo",
  kind,
  title: kind === "manager" ? "Claude" : "Shell",
  argv: ["claude"],
  rows: 24,
  cols: 80,
  created: 0,
  alive,
  exit_code: alive ? null : 1,
  error: "",
  remote_control: false,
});

class FakeSocket {
  static instances: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send() {}
  close() {}
}

class FakeApi extends ApiClient {
  posts: { path: string; body: unknown }[] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "GET" && path.endsWith("/terminals")) return [info("old", false)] as T;
    if (method === "POST") {
      this.posts.push({ path, body });
      if (path.endsWith("/terminals")) return info("sh-new", true, "shell") as T;
    }
    return {} as T;
  }
}

let fake: FakeApi;

const settle = (ms = 80) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  useApp.setState({ slug: "demo", panelMode: "right" });
  seen.xterm = [];
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  useChat.getState().reset("demo");
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("terminal panel", () => {
  it("never asks for a manager terminal", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    expect(fake.posts).toEqual([]);
    expect(seen.xterm).toEqual([]);
  });

  it("Changes toggles from the More menu", async () => {
    useChanges.setState({ open: {}, at: null });
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Show changes" }));
    expect(screen.getByRole("complementary", { name: /Changes/ })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Hide changes" }));
    expect(screen.queryByRole("complementary", { name: /Changes/ })).toBeNull();
  });

  it("terminal:send posts the text to the chat", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    await act(async () => {
      emit("terminal:send", { text: "one", submit: true });
    });
    await settle();
    expect(fake.posts).toEqual([{ path: "/api/ws/demo/chat/send", body: { text: "one", mode: "queue" } }]);
  });

  it("terminal:send without submit inserts the text into the draft and focuses the composer", async () => {
    useDrafts.setState({ drafts: {} });
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    await act(async () => {
      emit("terminal:send", { text: "@src/a.ts", submit: false });
    });
    await settle();
    expect(fake.posts).toEqual([]);
    expect(draftOf("demo").text).toBe("@src/a.ts");
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message to Claude" }));
    await act(async () => {
      emit("terminal:send", { text: "@src/b.ts", submit: false });
    });
    expect(draftOf("demo").text).toBe("@src/a.ts @src/b.ts");
    expect(fake.posts).toEqual([]);
  });

  it("terminal:focus shows the Claude section and focuses the composer", async () => {
    useApp.setState({ view: "board", panelMode: "hidden" });
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    await act(async () => emit("terminal:focus"));
    await settle();
    expect(useApp.getState().view).toBe("chat");
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message to Claude" }));
  });

  it("terminal:send queues while Claude is working", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    act(() => useChat.getState().applyBatch("demo", [{ seq: 1, type: "state", state: { state: "running" } }]));
    await act(async () => {
      emit("terminal:send", { text: "two", submit: true });
    });
    await settle();
    expect(fake.posts[0].body).toEqual({ text: "two", mode: "queue" });
  });

  it("terminal:restart with fresh starts a new chat", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    await act(async () => emit("terminal:restart", { fresh: true }));
    await settle();
    expect(fake.posts).toEqual([{ path: "/api/ws/demo/chat/new", body: {} }]);
  });

  it("terminal:restart without fresh posts chat/restart", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    await act(async () => emit("terminal:restart", { fresh: false }));
    await settle();
    expect(fake.posts).toEqual([{ path: "/api/ws/demo/chat/restart", body: {} }]);
  });

  it("restart asks first while Claude is working and posts nothing when declined", async () => {
    const ask = vi.spyOn(dialogs, "confirm").mockResolvedValue(false);
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    act(() => useChat.getState().applyBatch("demo", [{ seq: 1, type: "state", state: { state: "running" } }]));
    await act(async () => emit("terminal:restart", { fresh: false }));
    await settle();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(fake.posts).toEqual([]);
    ask.mockResolvedValue(true);
    await act(async () => emit("terminal:restart", { fresh: false }));
    await settle();
    expect(fake.posts).toEqual([{ path: "/api/ws/demo/chat/restart", body: {} }]);
    ask.mockRestore();
  });

  it("terminal:resume posts chat/resume with the session id", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    await act(async () => emit("terminal:resume", { sessionId: "3c6d66d1-531d-4b1e-8117-a9001c12c568" }));
    await settle();
    expect(fake.posts).toEqual([{ path: "/api/ws/demo/chat/resume", body: { session_id: "3c6d66d1-531d-4b1e-8117-a9001c12c568" } }]);
  });

  it("terminal:chats opens the Chats dialog and Escape closes it", async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <TerminalPanel slug="demo" visible />
      </QueryClientProvider>,
    );
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => emit("terminal:chats"));
    await settle();
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the palette has Restart Claude posting chat/restart and no Remote Control command", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    const commands = buildCommands();
    expect(commands.some((c) => /remote control/i.test(c.title) || c.id === "claude.remote")).toBe(false);
    await act(async () => {
      await commands.find((c) => c.id === "claude.restart")!.run();
    });
    await settle();
    expect(fake.posts).toEqual([{ path: "/api/ws/demo/chat/restart", body: {} }]);
  });
});

class LiveApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string): Promise<T> {
    if (method === "GET" && path.endsWith("/terminals")) return [info("mgr", true)] as T;
    return {} as T;
  }
}

describe("claude section chat", () => {
  beforeEach(() => setApi(new LiveApi()));

  it("shows the chat for the manager and no manager xterm", async () => {
    const { container } = render(<TerminalPanel slug="demo" visible />);
    await settle();
    expect(container.querySelector(".chat-host .chat")).not.toBeNull();
    expect(seen.xterm.map((x) => x.id)).toEqual([]);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(FakeSocket.instances[0].url).toContain("/api/chat/demo");
  });

  it("has no Claude tab, Manager view switch, Remote or Restart control", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Manager view" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Remote/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Restart Claude" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Past chats" })).toBeNull();
  });

  it("terminal:focus keeps the chat as the body", async () => {
    const { container } = render(<TerminalPanel slug="demo" visible />);
    await settle();
    await act(async () => emit("terminal:focus"));
    expect(container.querySelector(".chat-host .chat")).not.toBeNull();
  });

  it("the drawer is absent with no shells and ignores a manager info", async () => {
    const { container } = render(<TerminalPanel slug="demo" visible />);
    await settle();
    expect(container.querySelector(".term-drawer")).toBeNull();
    expect(screen.queryByRole("separator", { name: "Resize shells" })).toBeNull();
    expect(screen.queryByRole("tablist", { name: "Shells" })).toBeNull();
    await act(async () => emit("terminal:attach", info("mgr", true)));
    expect(container.querySelector(".term-drawer")).toBeNull();
    expect(seen.xterm).toEqual([]);
  });
});

class ShellsApi extends ApiClient {
  deleted: string[] = [];
  posts: { path: string; body: unknown }[] = [];
  constructor(private existing: TerminalInfo[] = [info("mgr", true), info("sh1", true, "shell"), info("sh2", true, "shell")]) {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "GET" && path.endsWith("/terminals")) return this.existing as T;
    if (method === "DELETE") this.deleted.push(path);
    if (method === "POST") {
      this.posts.push({ path, body });
      if (path.endsWith("/terminals")) return info("sh-new", true, "shell") as T;
    }
    return {} as T;
  }
}

class ExitedApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string): Promise<T> {
    if (method === "GET" && path.endsWith("/terminals")) return [info("sh1", true, "shell")] as T;
    if (method === "POST") throw new Error("spawn failed");
    return {} as T;
  }
}

const openMore = () => fireEvent.click(screen.getByRole("button", { name: "More" }));

const showShells = async () => {
  openMore();
  fireEvent.click(screen.getByRole("menuitem", { name: /^Show shells/ }));
  await settle();
};

describe("shell drawer", () => {
  let shells: ShellsApi;
  beforeEach(() => {
    shells = new ShellsApi();
    setApi(shells);
    useApp.setState({ view: "board", panelMode: "right", widths: {} });
  });

  it("live shells start hidden and the shell count shows in 'Show shells (N)'", async () => {
    const { container } = render(<TerminalPanel slug="demo" visible />);
    await settle();
    openMore();
    expect(screen.getByRole("menuitem", { name: "Show shells (2)" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect((container.querySelector(".term-drawer") as HTMLElement).hidden).toBe(true);
    await showShells();
    expect((container.querySelector(".term-drawer") as HTMLElement).hidden).toBe(false);
    openMore();
    expect(screen.getByRole("menuitem", { name: "Hide shells" })).toBeTruthy();
  });

  it("opens on New shell from the Shells button and the bus when there are none", async () => {
    setApi((shells = new ShellsApi([])));
    const { container } = render(<TerminalPanel slug="demo" visible />);
    await settle();
    expect(container.querySelector(".term-drawer")).toBeNull();
    await act(async () => emit("terminal:new-shell"));
    await settle();
    expect(shells.posts[0].path).toBe("/api/ws/demo/terminals");
    expect((shells.posts[0].body as { kind: string }).kind).toBe("shell");
    expect((container.querySelector(".term-drawer") as HTMLElement).hidden).toBe(false);
    expect(screen.getAllByRole("tab")).toHaveLength(1);
  });

  it("Show shells opens a first shell when there are none", async () => {
    setApi((shells = new ShellsApi([])));
    const { container } = render(<TerminalPanel slug="demo" visible />);
    await settle();
    await showShells();
    expect(shells.posts).toHaveLength(1);
    expect(container.querySelector(".term-drawer")).not.toBeNull();
  });

  it("opens on terminal:attach with a shell info", async () => {
    setApi((shells = new ShellsApi([])));
    const { container } = render(<TerminalPanel slug="demo" visible />);
    await settle();
    await act(async () => emit("terminal:attach", info("sh9", true, "shell")));
    expect((container.querySelector(".term-drawer") as HTMLElement).hidden).toBe(false);
    expect(screen.getByRole("tab", { name: /Shell/ }).getAttribute("aria-selected")).toBe("true");
  });

  it("terminal:drawer toggles it and Hide keeps the shells running", async () => {
    const { container } = render(<TerminalPanel slug="demo" visible />);
    await settle();
    const drawer = container.querySelector(".term-drawer") as HTMLElement;
    await act(async () => emit("terminal:drawer"));
    expect(drawer.hidden).toBe(false);
    await act(async () => emit("terminal:drawer"));
    expect(drawer.hidden).toBe(true);
    await act(async () => emit("terminal:drawer"));
    fireEvent.click(screen.getByRole("button", { name: "Hide shells" }));
    expect(drawer.hidden).toBe(true);
    expect(shells.deleted).toEqual([]);
    openMore();
    expect(screen.getByRole("menuitem", { name: "Show shells (2)" })).toBeTruthy();
    const latest = new Map(seen.xterm.map((x) => [x.id, x.visible]));
    expect([...latest.values()].some(Boolean)).toBe(false);
  });

  it("tabs are a Shells tablist with arrow keys", async () => {
    const user = userEvent.setup();
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    await showShells();
    screen.getByRole("tablist", { name: "Shells" });
    const [first, second] = screen.getAllByRole("tab");
    expect(first.getAttribute("aria-selected")).toBe("false");
    expect(second.getAttribute("aria-selected")).toBe("true");
    expect(second.tabIndex).toBe(0);
    expect(first.tabIndex).toBe(-1);
    const panel = document.getElementById(first.getAttribute("aria-controls")!)!;
    expect(panel.getAttribute("role")).toBe("tabpanel");
    expect(panel.getAttribute("aria-labelledby")).toBe(first.id);

    second.focus();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(first);
    await user.keyboard("{Enter}");
    expect(first.getAttribute("aria-selected")).toBe("true");
    expect(first.tabIndex).toBe(0);
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(second);
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(first);
  });

  it("close is a separate named button and closing the last shell removes the drawer", async () => {
    const { container } = render(<TerminalPanel slug="demo" visible />);
    await settle();
    await showShells();
    const [close1] = screen.getAllByRole("button", { name: "Close Shell" });
    expect(close1.closest('[role="tab"]')).toBeNull();
    fireEvent.click(close1);
    await settle();
    expect(shells.deleted).toEqual(["/api/terminals/sh1"]);
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Close Shell" }));
    await settle();
    expect(shells.deleted).toEqual(["/api/terminals/sh1", "/api/terminals/sh2"]);
    expect(container.querySelector(".term-drawer")).toBeNull();
  });

  it("middle-click closes a shell", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    await showShells();
    fireEvent(screen.getAllByRole("tab")[0], new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    await settle();
    expect(shells.deleted).toEqual(["/api/terminals/sh1"]);
  });

  it("the shell menu has Clear screen and text size", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    await showShells();
    const more = screen.getByRole("button", { name: "Shell options" });
    expect(more.getAttribute("aria-haspopup")).toBe("menu");
    fireEvent.click(more);
    const names = Array.from(screen.getByRole("menu").querySelectorAll('[role="menuitem"]')).map((el) => el.textContent);
    expect(names).toEqual(["Clear screen", "Bigger text", "Smaller text"]);
    const before = useApp.getState().terminalFontSize;
    fireEvent.click(screen.getByRole("menuitem", { name: "Bigger text" }));
    expect(useApp.getState().terminalFontSize).toBe(before + 1);
  });

  it("New Claude chat is a header button that posts chat/new", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    await settle();
    expect(shells.posts).toEqual([{ path: "/api/ws/demo/chat/new", body: {} }]);
  });

  it("no request ever posts a manager terminal", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    await showShells();
    fireEvent.click(screen.getByRole("button", { name: "New shell" }));
    await act(async () => emit("terminal:restart", { fresh: false }));
    await settle();
    const kinds = shells.posts.filter((p) => p.path.endsWith("/terminals")).map((p) => (p.body as { kind: string }).kind);
    expect(kinds).toEqual(["shell"]);
  });

  it("panel placement items in More when docked", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    openMore();
    expect(screen.getByRole("menuitemradio", { name: "Panel on the right" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Panel at the bottom" }));
    expect(useApp.getState().panelMode).toBe("bottom");
    openMore();
    expect(screen.getByRole("menuitemradio", { name: "Panel at the bottom" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitem", { name: /^Hide panel/ }));
    expect(useApp.getState().panelMode).toBe("hidden");
  });

  it("icon tooltips name their keys", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    await showShells();
    expect(screen.getByRole("button", { name: "Chats" }).title).toContain("Ctrl+Shift+H");
    expect(screen.getByRole("button", { name: "New shell" }).title).toContain("Ctrl+Shift+`");
    openMore();
    expect(screen.getByRole("menuitem", { name: /^Hide panel/ }).textContent).toContain("Ctrl+J");
    expect(screen.getByRole("menuitem", { name: /^Maximize panel/ }).textContent).toContain("Ctrl+Shift+M");
  });

  it("has no axe violations with and without the drawer", async () => {
    const { container } = render(<TerminalPanel slug="demo" visible />);
    await settle();
    expect(await axeViolations(container)).toEqual([]);
    await showShells();
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe("drawer splitter", () => {
  beforeEach(() => {
    setApi(new ShellsApi());
    useApp.setState({ view: "board", panelMode: "right", widths: {} });
  });

  const open = async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    await showShells();
    return screen.getByRole("separator", { name: "Resize shells" });
  };

  it("is a horizontal separator with a percent value", async () => {
    const bar = await open();
    expect(bar.getAttribute("aria-orientation")).toBe("horizontal");
    expect(bar.tabIndex).toBe(0);
    expect(bar.getAttribute("aria-valuenow")).toBe("30");
    expect(Number(bar.getAttribute("aria-valuemin"))).toBeLessThan(Number(bar.getAttribute("aria-valuemax")));
  });

  it("resizes by pointer and stores the height", async () => {
    const bar = await open();
    fireEvent.pointerDown(bar, { pointerId: 1, clientY: -240 });
    fireEvent.pointerMove(bar, { pointerId: 1, clientY: -320 });
    expect(useApp.getState().widths["shell-drawer"]).toBe(320);
    expect((document.querySelector(".term-drawer") as HTMLElement).style.height).toBe("320px");
    fireEvent.pointerMove(bar, { pointerId: 1, clientY: -10 });
    expect(useApp.getState().widths["shell-drawer"]).toBe(120);
    fireEvent.pointerUp(bar, { pointerId: 1 });
    fireEvent.pointerMove(bar, { pointerId: 1, clientY: -400 });
    expect(useApp.getState().widths["shell-drawer"]).toBe(120);
  });

  it("resizes by keys: Up grows, Down shrinks, Shift is 64, Home and End are the limits", async () => {
    const bar = await open();
    fireEvent.keyDown(bar, { key: "ArrowUp" });
    expect(useApp.getState().widths["shell-drawer"]).toBe(256);
    fireEvent.keyDown(bar, { key: "ArrowDown", shiftKey: true });
    expect(useApp.getState().widths["shell-drawer"]).toBe(192);
    fireEvent.keyDown(bar, { key: "Home" });
    expect(useApp.getState().widths["shell-drawer"]).toBe(120);
    fireEvent.keyDown(bar, { key: "End" });
    expect(useApp.getState().widths["shell-drawer"]).toBe(548);
  });

  it("double-click and Enter reset the height", async () => {
    const bar = await open();
    fireEvent.keyDown(bar, { key: "ArrowUp", shiftKey: true });
    expect(useApp.getState().widths["shell-drawer"]).toBe(304);
    fireEvent.doubleClick(bar);
    expect(useApp.getState().widths["shell-drawer"]).toBeUndefined();
    fireEvent.keyDown(bar, { key: "ArrowUp", shiftKey: true });
    fireEvent.keyDown(bar, { key: "Enter" });
    expect(useApp.getState().widths["shell-drawer"]).toBeUndefined();
  });
});

describe("exited terminal", () => {
  it("exited tabs say Exited", async () => {
    setApi(new ExitedApi());
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    await showShells();
    act(() => seen.exit.sh1(1));
    const tab = screen.getByRole("tab", { name: /Shell/ });
    expect(tab.textContent).toContain("Exited");
  });
});
