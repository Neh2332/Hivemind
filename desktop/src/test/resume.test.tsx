import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { BannerStack } from "@/chat/BannerStack";
import { EMPTY_STATE } from "@/chat/types";
import { applyChange, queryClient } from "@/lib/queries";
import { resumeChip } from "@/lib/resume";
import { useToasts } from "@/lib/toast";
import type { ClaudeUsage, ResumeInfo } from "@/lib/types";
import { useApp } from "@/store";
import { UsageDetails } from "@/terminal/UsageBar";
import { SettingsView } from "@/views/SettingsView";

const NOW = Date.UTC(2026, 10, 22, 12, 0, 0);
const NOW_S = NOW / 1000;

const info = (over: Partial<ResumeInfo> = {}): ResumeInfo => ({
  v: 1,
  state: "armed",
  stop_ts: "2026-11-22T11:00:04Z",
  session_id: "abc",
  term: "a1b2c3d4e5f6",
  account: "default",
  window: "five_hour",
  resets_at: NOW_S + 3600,
  due: NOW_S + 3720,
  text: "You've hit your session limit · resets 1pm",
  reason: "",
  sent_for: 0,
  sent_at: 0,
  updated: new Date(NOW).toISOString(),
  on: true,
  terminal: true,
  ...over,
});

const usage = (): ClaudeUsage => ({
  v: 1,
  term: "new2",
  received_at: NOW_S - 5,
  session_id: "abc",
  version: "2.1.330",
  model: { id: "claude-opus-5-5", display_name: "Opus" },
  rate_limits: { five_hour: { used_percentage: 100, resets_at: NOW_S + 3600 } },
});

class FakeApi extends ApiClient {
  calls: { method: string; path: string; body: unknown }[] = [];
  resume: ResumeInfo | null = info();
  resumeOn = true;
  settingsGate: Promise<void> | null = null;
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    this.calls.push({ method, path, body });
    if (method === "GET" && path.includes("/statusline")) return { usage: usage() } as T;
    if (method === "GET" && path.endsWith("/resume")) {
      if (!this.resume) throw new Error("boom");
      return structuredClone(this.resume) as T;
    }
    if (method === "POST" && path.endsWith("/resume/cancel")) {
      this.resume = this.resume && { ...this.resume, state: "skipped", reason: "Cancelled by you." };
      return structuredClone(this.resume) as T;
    }
    if (method === "GET" && path === "/api/resume/settings") {
      await this.settingsGate;
      return { on: this.resumeOn } as T;
    }
    if (method === "POST" && path === "/api/resume/settings") {
      this.resumeOn = (body as { on: boolean }).on;
      return { on: this.resumeOn } as T;
    }
    if (method === "GET") throw new Error(`no fixture for ${path}`);
    return {} as T;
  }
}

let fake: FakeApi;

const settle = (ms = 40) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

const shown = async (ui: React.ReactElement) => {
  render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
  await settle();
};

const paths = (method: string, suffix: string) => fake.calls.filter((c) => c.method === method && c.path.endsWith(suffix));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  fake = new FakeApi();
  setApi(fake);
  useApp.setState({ slug: "demo" });
  useToasts.setState({ toasts: [] });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("resumeChip", () => {
  const at = (s: number) => new Date(NOW + s * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  it("returns nothing when the switch is off or the state is idle", () => {
    expect(resumeChip(info({ on: false }), NOW)).toBeNull();
    expect(resumeChip(info({ state: "idle" }), NOW)).toBeNull();
  });

  it("shows when an armed schedule continues, with a cancel button", () => {
    expect(resumeChip(info(), NOW)).toEqual({ text: `↻ Continues at ${at(3720)}`, cls: "", cancel: true });
  });

  it("adds the weekday when the time is on another day", () => {
    const r = info({ due: NOW_S + 2 * 86400 });
    const day = new Date((NOW_S + 2 * 86400) * 1000).toLocaleDateString([], { weekday: "short" });
    expect(resumeChip(r, NOW)?.text).toBe(`↻ Continues at ${day} ${new Date(r.due * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`);
  });

  it("says continuing when the schedule is due, using the reason when there is one", () => {
    expect(resumeChip(info({ due: NOW_S - 1 }), NOW)).toEqual({ text: "↻ Continuing · any moment", cls: "", cancel: true });
    expect(resumeChip(info({ due: NOW_S - 1, reason: "Waiting for Claude to be ready." }), NOW)?.text).toBe("↻ Continuing · Waiting for Claude to be ready.");
  });

  it("marks unknown and failed with a bang, a word and a tone", () => {
    expect(resumeChip(info({ state: "unknown", reason: "Can't time this limit." }), NOW)).toEqual({ text: "! Can't time this limit.", cls: "warn", cancel: true });
    expect(resumeChip(info({ state: "failed", reason: "Claude didn't start." }), NOW)).toEqual({ text: "! Claude didn't start.", cls: "bad", cancel: true });
  });

  it("shows sent for 15 minutes and then fades", () => {
    const sent = info({ state: "sent", sent_at: NOW_S - 14 * 60 });
    expect(resumeChip(sent, NOW)).toEqual({ text: `✓ Sent continue at ${at(-14 * 60)}`, cls: "", cancel: false });
    expect(resumeChip(info({ state: "sent", sent_at: NOW_S - 15 * 60 }), NOW)).toBeNull();
  });

  it("shows skipped for 15 minutes and then fades", () => {
    const fresh = info({ state: "skipped", reason: "Cancelled by you.", updated: new Date(NOW - 14 * 60_000).toISOString() });
    expect(resumeChip(fresh, NOW)).toEqual({ text: "· Cancelled by you.", cls: "", cancel: false });
    expect(resumeChip({ ...fresh, updated: new Date(NOW - 15 * 60_000).toISOString() }, NOW)).toBeNull();
    expect(resumeChip({ ...fresh, updated: "" }, NOW)).toBeNull();
  });
});

const stack = () => shown(<BannerStack slug="demo" state={EMPTY_STATE} returnFocus={() => {}} />);
const banner = () => document.querySelector(".chat-banner") as HTMLElement | null;

describe("resume chip in the banner stack", () => {
  it("armed shows the limit banner with Cancel calling cancelResume and refetching", async () => {
    await stack();
    expect(banner()!.textContent).toMatch(/Usage limit reached\. Claude continues at /);
    const before = paths("GET", "/resume").length;
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await settle();
    expect(paths("POST", "/api/ws/demo/resume/cancel")).toHaveLength(1);
    expect(paths("GET", "/resume").length).toBe(before + 1);
    expect(banner()!.textContent).toContain("Cancelled by you.");
  });

  it("unknown and failed show a warn banner with Dismiss", async () => {
    fake.resume = info({ state: "unknown", reason: "Hivemind can't tell when this limit resets." });
    await stack();
    expect(banner()!.className).toContain("is-warn");
    expect(banner()!.textContent).toContain("Warning: Hivemind can't tell when this limit resets.");
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    cleanup();
    queryClient.clear();
    fake.resume = info({ state: "failed", reason: "Claude didn't start." });
    await stack();
    expect(banner()!.className).toContain("is-warn");
    expect(banner()!.textContent).toContain("Claude didn't start.");
  });

  it("Dismiss on an unknown limit cancels the schedule", async () => {
    fake.resume = info({ state: "unknown", reason: "Can't time this limit." });
    await stack();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await settle();
    expect(paths("POST", "/api/ws/demo/resume/cancel")).toHaveLength(1);
  });

  it("sent and skipped show info and Dismiss hides them", async () => {
    fake.resume = info({ state: "sent", sent_at: NOW_S - 60 });
    await stack();
    expect(banner()!.className).toContain("is-info");
    expect(banner()!.textContent).toContain("Sent continue at");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(banner()).toBeNull();
    expect(paths("POST", "/api/ws/demo/resume/cancel")).toHaveLength(0);
    cleanup();
    queryClient.clear();
    fake.resume = info({ state: "skipped", reason: "Cancelled by you.", updated: new Date(NOW - 60_000).toISOString() });
    await stack();
    expect(banner()!.className).toContain("is-info");
    expect(banner()!.textContent).toContain("Cancelled by you.");
  });

  it("renders nothing for idle or a rejected request", async () => {
    fake.resume = info({ state: "idle" });
    await stack();
    expect(banner()).toBeNull();
    cleanup();
    queryClient.clear();
    fake.resume = null;
    await stack();
    expect(banner()).toBeNull();
  });

  it("UsageDetails has no resume chip", async () => {
    await shown(<UsageDetails slug="demo" term="new2" />);
    expect(screen.queryByText(/Continu/)).toBeNull();
    expect(paths("GET", "/resume")).toHaveLength(0);
    expect(screen.getByRole("meter", { name: "5h" }).getAttribute("aria-valuetext")).toMatch(/^100% of the 5-hour limit/);
  });

  it("refetches the schedule when the hub reports a resume change", async () => {
    await stack();
    const before = paths("GET", "/resume").length;
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    applyChange("demo", ["resume"]);
    expect(spy).toHaveBeenCalledWith({ queryKey: ["resume", "demo"] });
    await settle();
    expect(paths("GET", "/resume").length).toBe(before + 1);
  });
});

describe("resume row in settings", () => {
  it("shows On by default and posts the new value on click", async () => {
    await shown(<SettingsView />);
    const button = screen.getByText("Continue after a usage limit").closest(".row")!.querySelector("button") as HTMLButtonElement;
    expect(button.textContent).toBe("On");
    fireEvent.click(button);
    await settle();
    expect(paths("POST", "/api/resume/settings").map((c) => c.body)).toEqual([{ on: false }]);
    expect(button.textContent).toBe("Off");
  });

  it("disables the button until the setting has loaded", async () => {
    let release: () => void = () => undefined;
    fake.settingsGate = new Promise((r) => {
      release = r;
    });
    await shown(<SettingsView />);
    const button = screen.getByText("Continue after a usage limit").closest(".row")!.querySelector("button") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    release();
    await settle();
    expect(button.disabled).toBe(false);
  });

  it("shows Off when the server says off", async () => {
    fake.resumeOn = false;
    await shown(<SettingsView />);
    const button = screen.getByText("Continue after a usage limit").closest(".row")!.querySelector("button") as HTMLButtonElement;
    expect(button.textContent).toBe("Off");
  });
});
