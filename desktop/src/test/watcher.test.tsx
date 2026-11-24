import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { ApiClient, setApi } from "@/lib/api";
import { useDialogs } from "@/lib/dialogs";
import { buildCommands } from "@/lib/commands";
import { queryClient } from "@/lib/queries";
import type { WatchNotes } from "@/lib/types";
import { useApp } from "@/store";
import { TeamView } from "@/views/TeamView";
import { FIXTURES } from "./fixtures";

let notes: WatchNotes;

class FakeApi extends ApiClient {
  calls: string[] = [];
  bodies: Record<string, unknown> = {};
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    this.calls.push(`${method} ${path}`);
    if (body !== undefined) this.bodies[`${method} ${path}`] = body;
    const bare = path.split("?")[0];
    if (method === "GET" && bare.endsWith("/watch/notes")) return structuredClone(notes) as T;
    if (method === "GET" && bare.endsWith("/shells")) return [] as T;
    for (const [re, value] of FIXTURES) if (re.test(bare)) return structuredClone(value) as T;
    if (method !== "GET") return { ok: true } as T;
    throw new Error(`no fixture for ${path}`);
  }
}

let fake: FakeApi;

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  notes = { enabled: true, pending: 0, notes: [] };
  useApp.setState({ slug: "demo", view: "team", widths: {} });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useDialogs.setState({ confirm: null });
});

async function settle(ms = 60) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

async function mountTeam() {
  render(
    <QueryClientProvider client={queryClient}>
      <TeamView />
      <Dialogs />
    </QueryClientProvider>,
  );
  await settle();
}

function dialog() {
  return within(screen.getByRole("alertdialog"));
}

const posts = () => fake.calls.filter((c) => c.startsWith("POST "));

describe("watcher switch on the Team view", () => {
  it("shows watcher off as a switch with a word and a symbol", async () => {
    notes = { enabled: false, pending: 0, notes: [] };
    await mountTeam();
    const sw = screen.getByRole("switch");
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(sw.textContent).toBe("○ Watcher off");
    expect(screen.getByText("Watcher off")).toBeTruthy();
  });

  it("shows watcher on as a switch", async () => {
    await mountTeam();
    const sw = screen.getByRole("switch");
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(sw.textContent).toBe("● Watcher on");
  });

  it("asks before turning the watcher off", async () => {
    await mountTeam();
    fireEvent.click(screen.getByRole("switch"));
    await settle();
    expect(useDialogs.getState().confirm?.title).toBe("Turn the watcher off?");
    expect(posts()).toEqual([]);
    fireEvent.click(dialog().getByRole("button", { name: "Turn off" }));
    await settle();
    expect(posts()).toEqual(["POST /api/ws/demo/watch/enabled"]);
    expect(fake.bodies["POST /api/ws/demo/watch/enabled"]).toEqual({ enabled: false });
  });

  it("keeps the watcher on when you cancel", async () => {
    await mountTeam();
    fireEvent.click(screen.getByRole("switch"));
    await settle();
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    await settle();
    expect(posts()).toEqual([]);
  });

  it("turns the watcher on without asking", async () => {
    notes = { enabled: false, pending: 0, notes: [] };
    await mountTeam();
    fireEvent.click(screen.getByRole("switch"));
    await settle();
    expect(useDialogs.getState().confirm).toBeNull();
    expect(fake.bodies["POST /api/ws/demo/watch/enabled"]).toEqual({ enabled: true });
  });

  it("has a palette command that flips the watcher", async () => {
    notes = { enabled: false, pending: 0, notes: [] };
    const cmd = buildCommands().find((c) => c.id === "watch.toggle");
    expect(cmd?.title).toBe("Turn the watcher on or off");
    await act(async () => {
      await cmd!.run();
    });
    expect(fake.calls).toContain("GET /api/ws/demo/watch/notes?limit=1");
    expect(fake.bodies["POST /api/ws/demo/watch/enabled"]).toEqual({ enabled: true });
  });
});
