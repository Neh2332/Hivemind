import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { emit } from "@/lib/bus";
import type { TerminalInfo } from "@/lib/types";
import { useApp } from "@/store";
import { TerminalPanel } from "@/terminal/TerminalPanel";

vi.mock("@/terminal/XTermView", () => ({ XTermView: () => null }));

const info = (id: string, alive: boolean): TerminalInfo => ({
  id,
  workspace: "demo",
  kind: "manager",
  title: "Claude",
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
