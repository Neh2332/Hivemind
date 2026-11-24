import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { emit } from "@/lib/bus";
import type { TerminalInfo } from "@/lib/types";
import { useApp } from "@/store";
import { TerminalPanel } from "@/terminal/TerminalPanel";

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
