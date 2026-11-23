import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CaptionStrip } from "@/components/shell/CaptionStrip";
import { Sidebar } from "@/components/shell/Sidebar";
import { ApiClient, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { LiveStream, setStream } from "@/lib/stream";
import type { TerminalInfo } from "@/lib/types";
import { useApp } from "@/store";
import { TerminalPanel } from "@/terminal/TerminalPanel";
import { SettingsView } from "@/views/SettingsView";
import { FIXTURES } from "./fixtures";

vi.mock("@/terminal/XTermView", () => ({ XTermView: () => null }));
vi.mock("@/terminal/ChatView", () => ({ ChatView: () => <div data-testid="chat-view" /> }));
vi.mock("@/views/scm/LinkGitHub", () => ({ LinkGitHub: () => null }));
vi.mock("@/components/ConnectClaude", async (importOriginal) => ({ ...(await importOriginal<object>()), useClaudeStatus: () => ({ data: undefined }) }));

const overview = FIXTURES.find(([re]) => re.test("/api/workspaces/demo/overview"))![1] as Record<string, unknown>;

const manager: TerminalInfo = {
  id: "m1",
  workspace: "demo",
  kind: "manager",
  title: "Claude",
  argv: ["claude"],
  rows: 24,
  cols: 80,
  created: 0,
  alive: true,
  exit_code: null,
  error: "",
  remote_control: false,
};

class FakeApi extends ApiClient {
  extra: [RegExp, unknown][] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string): Promise<T> {
    const bare = path.split("?")[0];
    if (/\/terminals$/.test(bare)) return (method === "GET" ? [manager] : manager) as T;
    if (method !== "GET") return { ok: true } as T;
    for (const [re, value] of [...this.extra, ...FIXTURES]) if (re.test(bare)) return structuredClone(value) as T;
    throw new Error(`no fixture for ${path}`);
  }
}

let fake: FakeApi;

const settle = (ms = 80) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

const wrap = (node: React.ReactNode) => <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>;

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  setStream(new LiveStream(fake));
  localStorage.clear();
  useApp.setState({ slug: "demo", view: "home", panelMode: "hidden", claudeView: "chat" });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("status bar items in their new place", () => {
  it("shows the branch in the Workspaces sidebar header and opens Source control", async () => {
    render(wrap(<Sidebar section="workspaces" />));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /main/ }));
    expect(useApp.getState().view).toBe("git");
  });

  it("shows no branch in the other sidebars", async () => {
    render(wrap(<Sidebar section="tasks" />));
    await settle();
    expect(screen.queryByRole("button", { name: /main/ })).toBeNull();
  });

  it("shows Live or Offline in the caption strip", async () => {
    render(wrap(<CaptionStrip />));
    await settle();
    expect(screen.getByText(/Offline/).textContent).toBe("○ Offline");
  });

  it("shows the manager model and the context meter in the Hive chat header", async () => {
    useApp.setState({ view: "chat" });
    render(wrap(<TerminalPanel slug="demo" visible />));
    await settle(150);
    expect(screen.getByTitle("Manager model").textContent).toBe("opus");
    const meter = screen.getByRole("meter", { name: "Context" });
    expect(meter.getAttribute("aria-valuenow")).toBe("120000");
    expect(meter.getAttribute("aria-valuemax")).toBe("300000");
    expect(screen.getByText("120k / 300k")).toBeTruthy();
  });

  it("says near the limit in words when the context is almost full", async () => {
    fake.extra = [[/\/overview$/, { ...overview, context_tokens: 270000 }]];
    useApp.setState({ view: "chat" });
    render(wrap(<TerminalPanel slug="demo" visible />));
    await settle(150);
    expect(screen.getByText("270k / 300k, near the limit")).toBeTruthy();
  });

  it("shows the meter in the side panel on other views", async () => {
    useApp.setState({ view: "board", panelMode: "right" });
    render(wrap(<TerminalPanel slug="demo" visible />));
    await settle(150);
    expect(screen.getByRole("meter", { name: "Context" })).toBeTruthy();
    expect(screen.getByTitle("Manager model").textContent).toBe("opus");
  });

  it("keeps the Remote Control button in the chat header", async () => {
    useApp.setState({ view: "chat" });
    render(wrap(<TerminalPanel slug="demo" visible />));
    await settle();
    expect(screen.getByRole("button", { name: /Remote/ })).toBeTruthy();
  });

  it("shows the version in Settings, Help", async () => {
    useApp.setState({ view: "settings" });
    render(wrap(<SettingsView />));
    await settle();
    expect(screen.getByText("Version")).toBeTruthy();
    expect(screen.getByText("v0.1.0")).toBeTruthy();
  });

  it("keeps the resume setting row next to the version", async () => {
    useApp.setState({ view: "settings" });
    render(wrap(<SettingsView />));
    await settle();
    expect(screen.getByText("Continue after a usage limit")).toBeTruthy();
  });
});
