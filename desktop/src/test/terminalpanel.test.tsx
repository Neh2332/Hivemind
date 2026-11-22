import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { emit } from "@/lib/bus";
import type { TerminalInfo } from "@/lib/types";
import { useApp } from "@/store";
import { TerminalPanel } from "@/terminal/TerminalPanel";

const seen = vi.hoisted(() => ({ xterm: [] as { id: string; visible: boolean }[], chat: [] as string[], mounts: 0 }));

vi.mock("@/terminal/XTermView", () => ({
  XTermView: (p: { sessionId: string; visible: boolean }) => {
    seen.xterm.push({ id: p.sessionId, visible: p.visible });
    return null;
  },
}));
vi.mock("@/terminal/ChatView", () => ({
  ChatView: (p: { sid: string; onShowTerminal: () => void }) => {
    seen.chat.push(p.sid);
    return (
      <div data-testid="chat-view">
        <button onClick={p.onShowTerminal}>show terminal</button>
      </div>
    );
  },
}));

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

class FakeApi extends ApiClient {
  creates: Record<string, unknown>[] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "GET" && path.endsWith("/terminals")) return [info("old", false)] as T;
    if (method === "POST" && path.endsWith("/terminals")) {
      this.creates.push(body as Record<string, unknown>);
      await new Promise((r) => setTimeout(r, 20));
      if (this.creates.length === 1) throw new Error("spawn failed");
      return info(`new${this.creates.length}`, true) as T;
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
  useApp.setState({ slug: "demo", panelMode: "right", claudeView: "chat" });
  seen.xterm = [];
  seen.chat = [];
  localStorage.clear();
});

afterEach(() => cleanup());

describe("terminal panel", () => {
  it("two quick sends after the manager exited ask for a manager without replace", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    expect(fake.creates).toHaveLength(1);
    await act(async () => {
      emit("terminal:send", { text: "one", submit: true });
      emit("terminal:send", { text: "two", submit: true });
    });
    await settle();
    expect(fake.creates).toHaveLength(3);
    expect(fake.creates.map((b) => b.replace)).toEqual([false, false, false]);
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

describe("claude view switch", () => {
  beforeEach(() => setApi(new LiveApi()));

  const lastVisible = (id: string) => [...seen.xterm].reverse().find((x) => x.id === id)?.visible;
  const switchButtons = () => ({ chat: screen.queryByRole("button", { name: "Chat" }), terminal: screen.queryByRole("button", { name: "Terminal" }) });

  it("shows the chat by default with the xterm mounted but hidden", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    expect(screen.getByTestId("chat-view")).toBeTruthy();
    expect(seen.chat).toContain("mgr");
    expect(switchButtons().chat?.getAttribute("aria-pressed")).toBe("true");
    expect(switchButtons().terminal?.getAttribute("aria-pressed")).toBe("false");
    expect(seen.xterm.some((x) => x.id === "mgr")).toBe(true);
    expect(lastVisible("mgr")).toBe(false);
  });

  it("switches to the terminal, shows the xterm and remembers the choice", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
    await settle(10);
    expect(screen.queryByTestId("chat-view")).toBeNull();
    expect(lastVisible("mgr")).toBe(true);
    expect(useApp.getState().claudeView).toBe("terminal");
    expect(JSON.parse(localStorage.getItem("hivemind.app") ?? "{}").state.claudeView).toBe("terminal");
    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    await settle(10);
    expect(screen.getByTestId("chat-view")).toBeTruthy();
    expect(lastVisible("mgr")).toBe(false);
    expect(JSON.parse(localStorage.getItem("hivemind.app") ?? "{}").state.claudeView).toBe("chat");
  });

  it("starts in the terminal when that was the saved choice", async () => {
    useApp.setState({ claudeView: "terminal" });
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    expect(screen.queryByTestId("chat-view")).toBeNull();
    expect(lastVisible("mgr")).toBe(true);
  });

  it("shows the switch only while the manager tab is active", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    expect(switchButtons().chat).toBeTruthy();
    await act(async () => emit("terminal:attach", info("sh1", true, "shell")));
    await settle(10);
    expect(switchButtons().chat).toBeNull();
    expect(switchButtons().terminal).toBeNull();
    fireEvent.click(screen.getByText("Claude"));
    await settle(10);
    expect(switchButtons().chat).toBeTruthy();
  });

  it("opens the terminal from the chat's own button", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "show terminal" }));
    await settle(10);
    expect(useApp.getState().claudeView).toBe("terminal");
  });

  it("follows the terminal:view bus event and opens the chat section instead of the panel", async () => {
    useApp.setState({ panelMode: "hidden", view: "home" });
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    await act(async () => emit("terminal:view", { view: "terminal" }));
    expect(useApp.getState().claudeView).toBe("terminal");
    expect(useApp.getState().panelMode).toBe("hidden");
    expect(useApp.getState().view).toBe("chat");
    await act(async () => emit("terminal:view", { view: "chat" }));
    expect(useApp.getState().claudeView).toBe("chat");
  });
});
