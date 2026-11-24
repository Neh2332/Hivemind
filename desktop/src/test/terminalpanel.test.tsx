import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { emit } from "@/lib/bus";
import type { TerminalInfo } from "@/lib/types";
import { useApp } from "@/store";
import { TerminalPanel } from "@/terminal/TerminalPanel";
import { axeViolations } from "./a11y";

const seen = vi.hoisted(() => ({ xterm: [] as { id: string; visible: boolean }[], focused: [] as string[] }));

vi.mock("@/terminal/XTermView", async () => {
  const { forwardRef, useImperativeHandle } = await import("react");
  return {
    XTermView: forwardRef<{ focus: () => void; clear: () => void }, { sessionId: string; visible: boolean }>((p, ref) => {
      seen.xterm.push({ id: p.sessionId, visible: p.visible });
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
  useApp.setState({ slug: "demo", panelMode: "right" });
  seen.xterm = [];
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

describe("claude section terminal", () => {
  beforeEach(() => setApi(new LiveApi()));

  const lastVisible = (id: string) => [...seen.xterm].reverse().find((x) => x.id === id)?.visible;

  it("shows the manager xterm and no Claude view group", async () => {
    const { container } = render(<TerminalPanel slug="demo" visible />);
    await settle();
    expect(lastVisible("mgr")).toBe(true);
    expect(screen.queryByRole("group", { name: "Claude view" })).toBeNull();
    expect(container.querySelector(".term-switch")).toBeNull();
  });

  it("has no chat host", async () => {
    const { container } = render(<TerminalPanel slug="demo" visible />);
    await settle();
    expect(container.querySelector(".chat-host")).toBeNull();
  });

  it("focuses the manager xterm on terminal:focus", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    await act(async () => emit("terminal:focus"));
    await settle(60);
    expect(seen.focused).toContain("mgr");
  });
});

class TwoTabsApi extends ApiClient {
  deleted: string[] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string): Promise<T> {
    if (method === "GET" && path.endsWith("/terminals")) return [info("mgr", true), info("sh1", true, "shell")] as T;
    if (method === "DELETE") this.deleted.push(path);
    return {} as T;
  }
}

class ExitedApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string): Promise<T> {
    if (method === "GET" && path.endsWith("/terminals")) return [info("mgr", false)] as T;
    if (method === "POST") throw new Error("spawn failed");
    return {} as T;
  }
}

describe("terminal tabs and header", () => {
  let two: TwoTabsApi;
  beforeEach(() => {
    two = new TwoTabsApi();
    setApi(two);
    useApp.setState({ view: "board", panelMode: "right" });
  });

  it("tabs are a tablist with arrow keys", async () => {
    const user = userEvent.setup();
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    screen.getByRole("tablist", { name: "Terminals" });
    const [claude, shell] = screen.getAllByRole("tab");
    expect(claude.getAttribute("aria-selected")).toBe("true");
    expect(shell.getAttribute("aria-selected")).toBe("false");
    expect(claude.tabIndex).toBe(0);
    expect(shell.tabIndex).toBe(-1);
    const panel = document.getElementById(claude.getAttribute("aria-controls")!)!;
    expect(panel.getAttribute("role")).toBe("tabpanel");
    expect(panel.getAttribute("aria-labelledby")).toBe(claude.id);

    claude.focus();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(shell);
    expect(shell.getAttribute("aria-selected")).toBe("false");
    await user.keyboard("{Enter}");
    expect(shell.getAttribute("aria-selected")).toBe("true");
    expect(shell.tabIndex).toBe(0);
    shell.focus();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(claude);
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(shell);
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(claude);
  });

  it("close is a separate named button", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    const close = screen.getByRole("button", { name: "Close Shell" });
    expect(close.closest('[role="tab"]')).toBeNull();
    fireEvent.click(close);
    await settle();
    expect(two.deleted).toEqual(["/api/terminals/sh1"]);
    expect(screen.getAllByRole("tab")).toHaveLength(1);
  });

  it("the manager tab has no close button", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    expect(screen.queryByRole("button", { name: "Close Claude" })).toBeNull();
  });

  it("More is a menu with menuitems", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    const more = screen.getByRole("button", { name: "More" });
    expect(more.getAttribute("aria-haspopup")).toBe("menu");
    fireEvent.click(more);
    const menu = screen.getByRole("menu");
    const names = Array.from(menu.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent);
    expect(names).toEqual(["Past chats…", "New Claude chat", "Restart and resume", "Clear screen", "Bigger text", "Smaller text"]);
  });

  it("panel placement is a Segmented control", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    const group = screen.getByRole("group", { name: "Panel position" });
    const right = within(group).getByRole("button", { name: "Right" });
    const bottom = within(group).getByRole("button", { name: "Bottom" });
    expect(right.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(bottom);
    expect(useApp.getState().panelMode).toBe("bottom");
  });

  it("icon buttons name their keys in the tooltip", async () => {
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    expect(screen.getByRole("button", { name: "New shell" }).title).toContain("Ctrl+Shift+`");
    expect(screen.getByRole("button", { name: "Past chats" }).title).toContain("Ctrl+Shift+H");
    expect(screen.getByRole("button", { name: "Hide panel" }).title).toContain("Ctrl+J");
    expect(screen.getByRole("button", { name: "Maximize panel" }).title).toContain("Ctrl+Shift+M");
  });

  it("has no axe violations", async () => {
    const { container } = render(<TerminalPanel slug="demo" visible />);
    await settle();
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe("exited terminal", () => {
  it("exited tabs say Exited", async () => {
    setApi(new ExitedApi());
    render(<TerminalPanel slug="demo" visible />);
    await settle();
    const tab = screen.getByRole("tab", { name: /Claude/ });
    expect(tab.textContent).toContain("Exited");
  });
});
