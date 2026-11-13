import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { TitleBar } from "@/components/TitleBar";
import { ApiClient, setApi } from "@/lib/api";
import { useDialogs } from "@/lib/dialogs";
import { queryClient } from "@/lib/queries";
import type { AppUpdate, Shell } from "@/lib/types";
import { useApp } from "@/store";
import { sortShells } from "@/views/team/shells";
import { TeamView } from "@/views/TeamView";
import { FIXTURES } from "./fixtures";

function shell(over: Partial<Shell>): Shell {
  return {
    id: "bmetro01",
    tool: "Bash",
    command: "npx react-native start",
    description: "Start Metro",
    title: "Start Metro",
    kind: "metro",
    label: "Metro bundler",
    session_id: "",
    cwd: "C:/demo",
    agent: "manager",
    task: null,
    started: Date.now() / 1000 - 30,
    stopped: null,
    stopped_by: null,
    ended: null,
    status: "running",
    pids: [11],
    processes: [{ pid: 11, name: "node.exe" }],
    has_output: true,
    size: 10,
    can_stop: true,
    ...over,
  };
}

let shells: Shell[] = [];
let outputs: Record<string, string[]> = {};
let update: AppUpdate;

class FakeApi extends ApiClient {
  calls: string[] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string): Promise<T> {
    this.calls.push(`${method} ${path}`);
    const bare = path.split("?")[0];
    const out = bare.match(/\/shells\/([a-z0-9]+)\/output$/);
    if (out) {
      const chunks = outputs[out[1]] ?? [];
      const offset = Number(new URLSearchParams(path.split("?")[1] ?? "").get("offset") ?? "-1");
      const full = chunks.join("");
      const start = offset < 0 ? 0 : offset;
      return { text: full.slice(start), offset: full.length, size: full.length, start, more: false, missing: false } as T;
    }
    if (bare.endsWith("/shells") && method === "GET") return structuredClone(shells) as T;
    if (bare.endsWith("/stop") && method === "POST") {
      const id = bare.split("/").at(-2);
      shells = shells.map((s) => (s.id === id ? { ...s, status: "stopped", stopped_by: "you", ended: Date.now() / 1000, can_stop: false } : s));
      return { ok: true, message: "Stopped." } as T;
    }
    if (method === "DELETE" && bare.includes("/shells/")) {
      const id = bare.split("/").at(-1);
      shells = shells.filter((s) => s.id !== id);
      return { ok: true } as T;
    }
    if (bare.endsWith("/shells/clear")) {
      const before = shells.length;
      shells = shells.filter((s) => s.status === "running");
      return { ok: true, removed: before - shells.length } as T;
    }
    if (bare === "/api/app/update") {
      if (method === "POST") {
        update = { ...update, running: true, started: Date.now() / 1000, message: "Updating Hivemind." };
      }
      return structuredClone(update) as T;
    }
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
  shells = [
    shell({}),
    shell({ id: "bdb00001", title: "Start Postgres", label: "Database", kind: "database", command: "docker compose up db", started: Date.now() / 1000 - 300 }),
    shell({ id: "btest001", title: "Run tests", label: "Tests", kind: "tests", status: "finished", can_stop: false, processes: [], pids: [], ended: Date.now() / 1000 - 5, started: Date.now() / 1000 - 600 }),
  ];
  outputs = { bmetro01: ["Welcome to Metro\n"], bdb00001: ["database system is ready\n"], btest001: ["3 passed\n"] };
  update = { available: true, reason: "", running: false, started: null, finished: null, exit_code: null, log: "", log_path: "C:/u/.hivemind/update.log" };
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

async function confirmDialog() {
  const btn = await screen.findByRole("button", { name: /Stop shell|Update and restart|Try again/ });
  fireEvent.click(btn);
  await settle();
}

describe("shells on the Team view", () => {
  it("lists every shell with a title and a status word", async () => {
    await mountTeam();
    expect(screen.getByText("Team overview")).toBeTruthy();
    expect(screen.getByText("Start Metro")).toBeTruthy();
    expect(screen.getByText("Start Postgres")).toBeTruthy();
    expect(screen.getByText("Run tests")).toBeTruthy();
    expect(screen.getAllByText(/● running/).length).toBe(2);
    expect(screen.getByText(/✓ finished/)).toBeTruthy();
    expect(screen.getByText("2 running")).toBeTruthy();
    expect(screen.getByText(/Working now/)).toBeTruthy();
  });

  it("sorts running shells first, newest first", () => {
    const sorted = sortShells(shells.slice().reverse());
    expect(sorted.map((s) => s.id)).toEqual(["bmetro01", "bdb00001", "btest001"]);
  });

  it("opens a shell and shows its command and output", async () => {
    await mountTeam();
    fireEvent.click(screen.getByText("Start Postgres"));
    await settle();
    expect(screen.getByText("docker compose up db")).toBeTruthy();
    expect(screen.getByTestId("shell-output").textContent).toContain("database system is ready");
    expect(screen.queryByText(/Working now/)).toBeNull();
  });

  it("appends new output while a shell runs", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await mountTeam();
      fireEvent.click(screen.getByText("Start Metro"));
      await settle();
      outputs.bmetro01.push("BUNDLE ./index.js\n");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
      });
      await settle();
      const text = screen.getByTestId("shell-output").textContent ?? "";
      expect(text).toContain("Welcome to Metro");
      expect(text).toContain("BUNDLE ./index.js");
      expect(text.indexOf("Welcome")).toBeLessThan(text.indexOf("BUNDLE"));
      expect(fake.calls.some((c) => /output\?offset=\d+/.test(c))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops a running shell after you confirm", async () => {
    await mountTeam();
    fireEvent.click(screen.getByText("Start Metro"));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /^Stop$/ }));
    await confirmDialog();
    expect(fake.calls).toContain("POST /api/ws/demo/shells/bmetro01/stop");
    await settle();
    expect(screen.getByTestId("shell-status").textContent).toContain("stopped");
    expect(screen.getByText(/Stopped by you/)).toBeTruthy();
  });

  it("does not stop the shell when you cancel", async () => {
    await mountTeam();
    fireEvent.click(screen.getByText("Start Metro"));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /^Stop$/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await settle();
    expect(fake.calls.some((c) => c.endsWith("/stop"))).toBe(false);
  });

  it("removes an ended shell and goes back to the overview", async () => {
    await mountTeam();
    fireEvent.click(screen.getByText("Run tests"));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Remove/ }));
    await settle();
    expect(fake.calls).toContain("DELETE /api/ws/demo/shells/btest001");
    expect(screen.queryByText("Run tests")).toBeNull();
    expect(screen.getByText(/Working now/)).toBeTruthy();
  });

  it("right-click offers Stop only for running shells", async () => {
    await mountTeam();
    fireEvent.contextMenu(screen.getByText("Run tests"));
    const stop = await screen.findByRole("menuitem", { name: /Stop/ });
    expect(stop.hasAttribute("disabled") || stop.getAttribute("aria-disabled") === "true").toBe(true);
    const remove = screen.getByRole("menuitem", { name: /Remove from list/ });
    expect(remove.hasAttribute("disabled") || remove.getAttribute("aria-disabled") === "true").toBe(false);
  });

  it("clears ended shells from the list", async () => {
    await mountTeam();
    fireEvent.click(screen.getByRole("button", { name: "Clear ended shells" }));
    await settle();
    expect(fake.calls).toContain("POST /api/ws/demo/shells/clear");
    expect(screen.queryByText("Run tests")).toBeNull();
    expect(screen.getByText("Start Metro")).toBeTruthy();
  });

  it("explains the empty list", async () => {
    shells = [];
    await mountTeam();
    expect(screen.getByText(/Shells Claude starts in the background show up here/)).toBeTruthy();
  });
});

describe("manager model", () => {
  it("switches the manager after you confirm", async () => {
    await mountTeam();
    fireEvent.click(screen.getByRole("button", { name: "Use Sonnet" }));
    await settle();
    expect(useDialogs.getState().confirm?.title).toBe("Run the manager on Sonnet?");
    const buttons = screen.getAllByRole("button", { name: "Use Sonnet" });
    fireEvent.click(buttons[buttons.length - 1]);
    await settle();
    expect(fake.calls).toContain("POST /api/ws/demo/manager/model");
  });

  it("leaves the model alone when you cancel", async () => {
    await mountTeam();
    fireEvent.click(screen.getByRole("button", { name: "Use Sonnet" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await settle();
    expect(fake.calls).not.toContain("POST /api/ws/demo/manager/model");
  });
});

async function mountTitle() {
  render(
    <QueryClientProvider client={queryClient}>
      <TitleBar />
      <Dialogs />
    </QueryClientProvider>,
  );
  await settle();
}

describe("update button", () => {
  it("starts the update after you confirm and shows that it is running", async () => {
    await mountTitle();
    fireEvent.click(screen.getByRole("button", { name: "Update Hivemind" }));
    await confirmDialog();
    expect(fake.calls).toContain("POST /api/app/update");
    expect(await screen.findByRole("button", { name: "Updating Hivemind" })).toBeTruthy();
    expect(screen.getByText("Updating")).toBeTruthy();
  });

  it("does nothing when you cancel", async () => {
    await mountTitle();
    fireEvent.click(screen.getByRole("button", { name: "Update Hivemind" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await settle();
    expect(fake.calls).not.toContain("POST /api/app/update");
  });

  it("explains why it can't update when the source folder is missing", async () => {
    update = { ...update, available: false, reason: "Hivemind isn't installed from a source folder." };
    await mountTitle();
    const btn = screen.getByRole("button", { name: "Update Hivemind" });
    expect(btn.getAttribute("title")).toContain("not available here");
    fireEvent.click(btn);
    await settle();
    expect(fake.calls).not.toContain("POST /api/app/update");
    expect(useDialogs.getState().confirm).toBeNull();
  });

  it("shows the log after a failed update and can try again", async () => {
    update = { ...update, started: 1, finished: 2, exit_code: 1, log: "error: tauri build failed" };
    await mountTitle();
    fireEvent.click(screen.getByRole("button", { name: "Hivemind update failed" }));
    expect(await screen.findByText(/tauri build failed/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    await confirmDialog();
    expect(fake.calls).toContain("POST /api/app/update");
  });
});
