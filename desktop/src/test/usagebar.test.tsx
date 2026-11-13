import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { applyChange, queryClient } from "@/lib/queries";
import type { ClaudeUsage, TerminalInfo } from "@/lib/types";
import { useApp } from "@/store";
import { TerminalPanel } from "@/terminal/TerminalPanel";
import { ageText, level, resetsIn, UsageBar } from "@/terminal/UsageBar";

vi.mock("@/terminal/XTermView", () => ({ XTermView: () => null }));

const NOW = Date.UTC(2026, 10, 13, 12, 0, 0);
const NOW_S = NOW / 1000;

const info = (id: string, kind: TerminalInfo["kind"]): TerminalInfo => ({
  id,
  workspace: "demo",
  kind,
  title: kind === "manager" ? "Claude" : "Shell",
  argv: [kind === "manager" ? "claude" : "pwsh"],
  rows: 24,
  cols: 80,
  created: 0,
  alive: true,
  exit_code: null,
  error: "",
  remote_control: false,
});

const full = (): ClaudeUsage => ({
  v: 1,
  term: "new2",
  received_at: NOW_S - 5,
  session_id: "abc",
  version: "2.1.323",
  model: { id: "claude-opus-5-5", display_name: "Opus" },
  effort: { level: "high" },
  context_window: { used_percentage: 8, context_window_size: 200000, total_input_tokens: 15500, total_output_tokens: 1200 },
  cost: { total_cost_usd: 0.01234, total_duration_ms: 45000, total_api_duration_ms: 2300, total_lines_added: 156, total_lines_removed: 23 },
  exceeds_200k_tokens: false,
  rate_limits: {
    five_hour: { used_percentage: 23.5, resets_at: NOW_S + 2 * 3600 },
    seven_day: { used_percentage: 41.2, resets_at: NOW_S + 3 * 86400 },
  },
});

class FakeApi extends ApiClient {
  paths: string[] = [];
  usage: ClaudeUsage | null = full();
  terminals: TerminalInfo[] = [info("new2", "manager"), info("sh1", "shell")];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string): Promise<T> {
    this.paths.push(path);
    if (method === "GET" && path.endsWith("/terminals")) return this.terminals as T;
    if (method === "GET" && path.includes("/statusline")) return { usage: this.usage } as T;
    return {} as T;
  }
}

let fake: FakeApi;

const settle = (ms = 40) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

async function bar(usage: ClaudeUsage | null) {
  fake.usage = usage;
  render(
    <QueryClientProvider client={queryClient}>
      <UsageBar slug="demo" term="new2" />
    </QueryClientProvider>,
  );
  await settle();
}

const item = (text: string | RegExp) => screen.getByText(text).closest(".usage-item") as HTMLElement;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  fake = new FakeApi();
  setApi(fake);
  useApp.setState({ slug: "demo", panelMode: "right" });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("usage bar helpers", () => {
  it("resetsIn counts down in minutes, hours and days", () => {
    expect(resetsIn(NOW_S + 4 * 60, NOW)).toBe("4m");
    expect(resetsIn(NOW_S + 3 * 60 + 30, NOW)).toBe("4m");
    expect(resetsIn(NOW_S + 2 * 3600 + 10 * 60, NOW)).toBe("2h 10m");
    expect(resetsIn(NOW_S + 3 * 86400 + 4 * 3600, NOW)).toBe("3d 4h");
    expect(resetsIn(NOW_S, NOW)).toBeNull();
    expect(resetsIn(NOW_S - 60, NOW)).toBeNull();
  });

  it("ageText covers each bucket and the stale edge", () => {
    expect(ageText(NOW_S - 10, NOW)).toEqual({ text: "updated just now", stale: false });
    expect(ageText(NOW_S - 5 * 60, NOW)).toEqual({ text: "updated 5m ago", stale: false });
    expect(ageText(NOW_S - 1799, NOW)).toEqual({ text: "updated 29m ago", stale: false });
    expect(ageText(NOW_S - 1800, NOW)).toEqual({ text: "updated 30m ago (old)", stale: true });
    expect(ageText(NOW_S - 2 * 3600, NOW)).toEqual({ text: "updated 2h ago (old)", stale: true });
    expect(ageText(NOW_S - 30 * 3600, NOW)).toEqual({ text: "updated 1d ago (old)", stale: true });
  });

  it("level marks high at 80 and full at 100", () => {
    expect(level(79.9)).toBe("ok");
    expect(level(80)).toBe("high");
    expect(level(99.9)).toBe("high");
    expect(level(100)).toBe("full");
  });
});

describe("usage bar", () => {
  it("shows every item for a full payload", async () => {
    await bar(full());
    expect(screen.getByText("Opus")).toBeTruthy();
    expect(screen.getByText(/Context 8%/)).toBeTruthy();
    expect(screen.getByText(/^5h 24% · resets in 2h 0m$/)).toBeTruthy();
    expect(screen.getByText(/^Week 41% · resets in 3d 0h$/)).toBeTruthy();
    expect(screen.getByText("Session ~$0.01")).toBeTruthy();
    expect(screen.getByText("updated just now")).toBeTruthy();
    const meter = document.querySelector(".usage-meter > span") as HTMLElement;
    expect(meter.style.width).toBe("8%");
  });

  it("hides rate limits when they are missing and never shows 0", async () => {
    const u = full();
    delete u.rate_limits;
    await bar(u);
    const text = document.querySelector(".usage-summary")!.textContent!;
    expect(text).not.toMatch(/5h|Week|0%/);
    expect(screen.getByText("Opus")).toBeTruthy();
  });

  it("hides the context item and the session item when their fields are missing", async () => {
    const u = full();
    delete u.context_window!.used_percentage;
    delete u.cost!.total_cost_usd;
    await bar(u);
    const text = document.querySelector(".usage-summary")!.textContent!;
    expect(text).not.toContain("Context");
    expect(text).not.toContain("Session");
    expect(document.querySelector(".usage-meter")).toBeNull();
  });

  it("marks a high window with a word, not only a color", async () => {
    const u = full();
    u.rate_limits!.five_hour!.used_percentage = 85;
    u.context_window!.used_percentage = 90;
    await bar(u);
    const five = item(/^5h 85%/);
    expect(five.className).toContain("warn");
    expect(five.textContent).toContain("! high");
    const ctx = item(/Context 90%/);
    expect(ctx.className).toContain("warn");
    expect(ctx.textContent).toContain("! high");
  });

  it("marks a full window as limit reached", async () => {
    const u = full();
    u.rate_limits!.five_hour!.used_percentage = 100;
    await bar(u);
    const five = item(/^5h 100%/);
    expect(five.className).toContain("bad");
    expect(five.textContent).toContain("! limit reached");
  });

  it("shows old data with its age and the stale class", async () => {
    const u = full();
    u.received_at = NOW_S - 2 * 3600;
    await bar(u);
    const age = screen.getByText("updated 2h ago (old)");
    expect(age.className).toContain("stale");
    cleanup();
    queryClient.clear();
    u.received_at = NOW_S - 30 * 3600;
    await bar(u);
    expect(screen.getByText("updated 1d ago (old)").className).toContain("stale");
  });

  it("hides a window whose reset time has passed", async () => {
    const u = full();
    u.rate_limits!.five_hour!.resets_at = NOW_S - 60;
    await bar(u);
    const text = document.querySelector(".usage-summary")!.textContent!;
    expect(text).not.toContain("5h");
    expect(text).toContain("Week 41%");
  });

  it("shows the window without a countdown when resets_at alone is missing", async () => {
    const u = full();
    delete u.rate_limits!.five_hour!.resets_at;
    await bar(u);
    expect(screen.getByText(/^5h 24%$/)).toBeTruthy();
  });

  it("shows the hint when there is no usage yet", async () => {
    await bar(null);
    const hint = screen.getByText("Usage shows here after Claude's status line runs");
    expect(hint.getAttribute("title")).toContain("trusted in Claude");
  });

  it("toggles the details with a click", async () => {
    await bar(full());
    const summary = document.querySelector(".usage-summary") as HTMLElement;
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    expect(summary.getAttribute("title")).toContain("5-hour limit: 24% used");
    fireEvent.click(summary);
    expect(summary.getAttribute("aria-expanded")).toBe("true");
    const details = document.querySelector(".usage-details")!.textContent!;
    expect(details).toContain("5-hour limit: 24% used");
    expect(details).toContain("Model: Opus (claude-opus-5-5), effort high");
    expect(details).toContain("Context: 15,500 of 200,000 tokens (8%)");
    expect(details).toContain("Session: ~$0.01 at API list prices");
    expect(details).toContain("+156 / -23 lines");
    expect(details).toContain("Claude Code 2.1.323, updated just now");
    fireEvent.click(summary);
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector(".usage-details")).toBeNull();
  });

  it("refetches when the hub reports a statusline change", async () => {
    await bar(full());
    const before = fake.paths.filter((p) => p.includes("/statusline")).length;
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    applyChange("demo", ["statusline"]);
    expect(spy).toHaveBeenCalledWith({ queryKey: ["statusline", "demo"] });
    await settle();
    expect(fake.paths.filter((p) => p.includes("/statusline")).length).toBe(before + 1);
  });
});

describe("usage bar in the terminal panel", () => {
  it("asks for the active manager's file and hides on a shell tab", async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <TerminalPanel slug="demo" visible />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(document.querySelector(".usage-bar")).not.toBeNull());
    expect(fake.paths).toContain("/api/ws/demo/statusline?term=new2");
    fireEvent.click(screen.getByText("Shell"));
    await settle();
    expect(document.querySelector(".usage-bar")).toBeNull();
    fireEvent.click(screen.getByText("Claude"));
    await settle();
    expect(document.querySelector(".usage-bar")).not.toBeNull();
  });
});
