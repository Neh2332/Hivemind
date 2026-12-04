import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { applyChange, queryClient } from "@/lib/queries";
import type { ClaudeUsage, TerminalInfo } from "@/lib/types";
import { useApp } from "@/store";
import { TerminalPanel } from "@/terminal/TerminalPanel";
import { ageText, level, resetsIn, UsageDetails } from "@/terminal/UsageBar";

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

async function details(usage: ClaudeUsage | null) {
  fake.usage = usage;
  render(
    <QueryClientProvider client={queryClient}>
      <UsageDetails slug="demo" term="new2" />
    </QueryClientProvider>,
  );
  await settle();
}

const meter = (name: string) => screen.getByRole("meter", { name });
const meterBox = (name: string) => meter(name).closest(".hv-meter") as HTMLElement;
const text = () => document.querySelector(".usage-details")!.textContent!;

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

describe("usage details", () => {
  it("shows the 5h and Week meters, the session cost and the age, without a Context meter", async () => {
    await details(full());
    expect(screen.queryByRole("meter", { name: "Context" })).toBeNull();
    expect(meterBox("5h").textContent).toBe("5h24% · resets in 2h 0m");
    expect(meterBox("Week").textContent).toBe("Week41% · resets in 3d 0h");
    expect(screen.getByText("Session ~$0.01")).toBeTruthy();
    expect(screen.getByText("updated just now")).toBeTruthy();
  });

  it("lists the model, run time and version lines, and leaves context to the header meter", async () => {
    await details(full());
    const lines = [...document.querySelectorAll(".usage-lines li")].map((li) => li.textContent);
    expect(lines).toEqual([
      "Model: Opus (claude-opus-5-5), effort high",
      "Session: Running 0m 45s, 0m 2s waiting on the API, +156 / -23 lines",
      "Claude Code 2.1.323",
    ]);
  });

  it("shows each limit, the cost and the age once", async () => {
    await details(full());
    const all = text();
    expect(all.match(/24%/g)).toHaveLength(1);
    expect(all.match(/41%/g)).toHaveLength(1);
    expect(all.match(/updated just now/g)).toHaveLength(1);
    expect(all.match(/\$0\.01/g)).toHaveLength(1);
    expect(screen.getByText("Session ~$0.01").getAttribute("title")).toContain("API list prices");
  });

  it("usage is a meter with a text value", async () => {
    await details(full());
    const five = meter("5h");
    expect(five.getAttribute("aria-valuenow")).toBe("23.5");
    expect(five.getAttribute("aria-valuemin")).toBe("0");
    expect(five.getAttribute("aria-valuemax")).toBe("100");
    expect(five.getAttribute("aria-valuetext")).toBe("24% of the 5-hour limit, resets in 2h 0m");
    expect(meter("Week").getAttribute("aria-valuetext")).toBe("41% of the weekly limit, resets in 3d 0h");
  });

  it("has no axe violations", async () => {
    const { axeViolations } = await import("./a11y");
    await details(full());
    expect(await axeViolations(document.querySelector(".usage-details")!)).toEqual([]);
  });

  it("hides rate limits when they are missing and never shows 0", async () => {
    const u = full();
    delete u.rate_limits;
    await details(u);
    expect(text()).not.toMatch(/5h|Week|0%/);
    expect(screen.queryByRole("meter")).toBeNull();
  });

  it("hides the session item when the cost is missing", async () => {
    const u = full();
    delete u.cost!.total_cost_usd;
    await details(u);
    expect(screen.queryByText(/^Session ~/)).toBeNull();
  });

  it("marks a high window with a word, not only a color", async () => {
    const u = full();
    u.rate_limits!.five_hour!.used_percentage = 85;
    await details(u);
    expect(meter("5h").className).toContain("is-warn");
    expect(meterBox("5h").textContent).toContain("85% · resets in 2h 0m ! high");
    expect(meter("5h").getAttribute("aria-valuetext")).toBe("85% of the 5-hour limit, resets in 2h 0m, high");
  });

  it("marks a full window as limit reached", async () => {
    const u = full();
    u.rate_limits!.five_hour!.used_percentage = 100;
    await details(u);
    expect(meter("5h").className).toContain("is-fail");
    expect(meterBox("5h").textContent).toContain("! limit reached");
    expect(meter("5h").getAttribute("aria-valuetext")).toContain(", limit reached");
  });

  it("shows old data with its age and the stale class", async () => {
    const u = full();
    u.received_at = NOW_S - 2 * 3600;
    await details(u);
    const age = screen.getByText("updated 2h ago (old)");
    expect(age.className).toContain("stale");
    cleanup();
    queryClient.clear();
    u.received_at = NOW_S - 30 * 3600;
    await details(u);
    expect(screen.getByText("updated 1d ago (old)").className).toContain("stale");
  });

  it("hides a window whose reset time has passed", async () => {
    const u = full();
    u.rate_limits!.five_hour!.resets_at = NOW_S - 60;
    await details(u);
    expect(text()).not.toContain("5h");
    expect(meterBox("Week").textContent).toContain("41%");
  });

  it("shows the window without a countdown when resets_at alone is missing", async () => {
    const u = full();
    delete u.rate_limits!.five_hour!.resets_at;
    await details(u);
    expect(meterBox("5h").textContent).toBe("5h24%");
    expect(meter("5h").getAttribute("aria-valuetext")).toBe("24% of the 5-hour limit");
  });

  it("shows the hint with its title when there is no usage yet", async () => {
    await details(null);
    const hint = screen.getByText("Usage shows here after Claude's first reply");
    expect(hint.getAttribute("title")).toContain("after each reply");
  });

  it("refetches when the hub reports a statusline change", async () => {
    await details(full());
    const before = fake.paths.filter((p) => p.includes("/statusline")).length;
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    applyChange("demo", ["statusline"]);
    expect(spy).toHaveBeenCalledWith({ queryKey: ["statusline", "demo"] });
    await settle();
    expect(fake.paths.filter((p) => p.includes("/statusline")).length).toBe(before + 1);
  });
});

describe("usage in the terminal panel", () => {
  it("shows no usage details in the chat and asks for no statusline file", async () => {
    vi.stubGlobal("WebSocket", class {
      send() {}
      close() {}
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TerminalPanel slug="demo" visible />
      </QueryClientProvider>,
    );
    await settle();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(document.querySelector(".usage-details")).toBeNull();
    expect(fake.paths.some((p) => p.includes("/statusline"))).toBe(false);
    vi.unstubAllGlobals();
  });
});
