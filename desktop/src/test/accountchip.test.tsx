import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { LimitWatcher } from "@/components/LimitWatcher";
import { CaptionStrip } from "@/components/shell/CaptionStrip";
import { ApiClient, setApi } from "@/lib/api";
import { on } from "@/lib/bus";
import { buildCommands } from "@/lib/commands";
import { useDialogs } from "@/lib/dialogs";
import { claimMainFocus } from "@/lib/focus";
import { queryClient } from "@/lib/queries";
import { useToasts } from "@/lib/toast";
import type { Account, AccountsSnapshot, AccountSwitchResult, TerminalInfo } from "@/lib/types";
import { useApp } from "@/store";
import { FIXTURES } from "./fixtures";

const sec = Math.floor(Date.now() / 1000);

const acc = (name: string, over: Partial<Account> = {}): Account => ({
  name,
  dir: `C:/u/.claude-${name}`,
  default: name === "default",
  exists: true,
  email: `${name}@x.com`,
  problems: [],
  usage: null,
  ...over,
});

const use = (five: number, seven: number, reset = sec + 3600): Account["usage"] => ({
  received_at: sec - 7200,
  five_hour: { used_percentage: five, resets_at: reset },
  seven_day: { used_percentage: seven, resets_at: reset },
});

const snap = (accounts: Account[], over: Partial<AccountsSnapshot> = {}): AccountsSnapshot => ({
  active: "default",
  home: "C:/u/.claude",
  env_override: false,
  accounts,
  running: [],
  ...over,
});

const term = (workspace: string): TerminalInfo => ({
  id: `t-${workspace}`,
  workspace,
  kind: "manager",
  title: "Claude",
  argv: [],
  rows: 24,
  cols: 80,
  created: 1,
  alive: true,
  exit_code: null,
  error: "",
  remote_control: false,
});

class FakeApi extends ApiClient {
  posts: { path: string; body: unknown }[] = [];
  snapshot = snap([acc("default", { usage: use(41, 12) }), acc("work"), acc("new", { email: "" })]);
  result: AccountSwitchResult | null = null;
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const bare = path.split("?")[0];
    if (bare === "/api/accounts" && method === "GET") return structuredClone(this.snapshot) as T;
    if (method !== "GET") {
      this.posts.push({ path: bare, body });
      if (bare === "/api/accounts/switch") return structuredClone(this.result) as T;
      return { ok: true } as T;
    }
    for (const [re, value] of FIXTURES) if (re.test(bare)) return structuredClone(value) as T;
    throw new Error(`no fixture for ${path}`);
  }
}

let fake: FakeApi;
let attached: TerminalInfo[];
let off: () => void;

const toasts = () => useToasts.getState().toasts;
const settle = async (ms = 60) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
};

const switched = (restarted: TerminalInfo[]): AccountSwitchResult => ({
  active: "work",
  restarted,
  failed: [],
  snapshot: snap(fake.snapshot.accounts, { active: "work" }),
});

async function mountBar() {
  render(
    <QueryClientProvider client={queryClient}>
      <CaptionStrip />
      <Dialogs />
    </QueryClientProvider>,
  );
  await settle();
}

async function mountWatcher() {
  render(
    <QueryClientProvider client={queryClient}>
      <LimitWatcher />
    </QueryClientProvider>,
  );
  await settle();
}

const chip = () => screen.getByRole("button", { name: /default@x\.com|work@x\.com/ });

const openMenu = async () => {
  fireEvent.click(chip());
  await settle(0);
};

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  attached = [];
  off = on("terminal:attach", (t) => attached.push(t));
  useApp.setState({ slug: "demo", view: "team", widths: {} });
});

afterEach(() => {
  off();
  cleanup();
  queryClient.clear();
  useDialogs.setState({ confirm: null });
  useToasts.setState({ toasts: [] });
});

describe("account chip", () => {
  it("shows the email label and the tooltip", async () => {
    await mountBar();
    expect(chip().textContent).toBe("default@x.com");
    expect(chip().getAttribute("title")).toBe("Claude account: default@x.com (default). Click to switch.");
  });

  it("lists every account with a check, aria-checked and a hint", async () => {
    await mountBar();
    await openMenu();
    const rows = screen.getAllByRole("menuitemradio");
    expect(rows.map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    expect(rows[0].querySelector("svg")).toBeTruthy();
    expect(rows[1].querySelector("svg")).toBeNull();
    expect(rows[0].textContent).toContain("Active · default · 5h 41% · week 12% (2h ago)");
    expect(rows[1].textContent).toContain("work · usage not seen yet");
    expect(rows[2].textContent).toContain("new · ⚠ not logged in");
    expect(screen.getByRole("menuitem", { name: "Add account…" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Manage accounts" })).toBeTruthy();
  });

  it("switches in two clicks without a confirm when Claude is idle, and attaches this workspace", async () => {
    fake.snapshot = snap(fake.snapshot.accounts, { running: [{ slug: "demo", workspace: "Demo", term: "a", account: "default", busy: false }] });
    fake.result = switched([term("demo")]);
    await mountBar();
    await openMenu();
    fireEvent.click(screen.getByRole("menuitemradio", { name: /work@x\.com/ }));
    await settle();
    expect(useDialogs.getState().confirm).toBeNull();
    expect(fake.posts).toEqual([{ path: "/api/accounts/switch", body: { name: "work" } }]);
    expect(attached.map((t) => t.workspace)).toEqual(["demo"]);
    expect(toasts()[0]).toMatchObject({ kind: "success", title: "Switched to work@x.com" });
  });

  it("confirms when Claude is busy and posts nothing on cancel", async () => {
    fake.snapshot = snap(fake.snapshot.accounts, { running: [{ slug: "demo", workspace: "Demo", term: "a", account: "default", busy: true }] });
    await mountBar();
    await openMenu();
    fireEvent.click(screen.getByRole("menuitemradio", { name: /work@x\.com/ }));
    await settle();
    expect(useDialogs.getState().confirm?.title).toBe("Switch Claude to work@x.com?");
    await act(async () => useDialogs.getState().confirm?.resolve(null));
    await settle();
    expect(fake.posts).toEqual([]);
  });

  it("marks a workspace whose Claude runs on another account", async () => {
    fake.snapshot = snap(fake.snapshot.accounts, { running: [{ slug: "demo", workspace: "Demo", term: "a", account: "work", busy: false }] });
    await mountBar();
    expect(chip().textContent).toBe("⚠ default@x.com");
    expect(chip().getAttribute("title")).toBe("Claude in this workspace still runs on work@x.com. Switch or restart Claude to use default@x.com.");
  });

  it("opens the add prompt and the settings view from the menu", async () => {
    await mountBar();
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Add account…" }));
    await settle();
    expect(useDialogs.getState().confirm?.title).toBe("Add a Claude account");
    await act(async () => useDialogs.getState().confirm?.resolve(null));
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Manage accounts" }));
    expect(useApp.getState().view).toBe("settings");
    expect(claimMainFocus()).toBe(true);
  });

  it("adds the limit suffix when the active account is at its limit", async () => {
    fake.snapshot = snap([acc("default", { usage: use(100, 5) }), acc("work")]);
    await mountBar();
    expect(chip().textContent).toBe("default@x.com · ⚠ limit reached");
  });
});

describe("account palette commands", () => {
  it("switches to each other account, adds and manages", async () => {
    queryClient.setQueryData(["accounts"], fake.snapshot);
    fake.result = switched([]);
    const cmds = buildCommands().filter((c) => c.group === "Claude" && c.title.startsWith("Claude account:"));
    expect(cmds.map((c) => c.title)).toEqual(["Claude account: switch to work@x.com", "Claude account: switch to new", "Claude account: add…", "Claude account: manage"]);
    await act(async () => cmds[0].run());
    expect(fake.posts).toEqual([{ path: "/api/accounts/switch", body: { name: "work" } }]);
    await act(async () => cmds[3].run());
    expect(useApp.getState().view).toBe("settings");
    await act(async () => {
      void cmds[2].run();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(useDialogs.getState().confirm?.title).toBe("Add a Claude account");
  });
});

describe("LimitWatcher", () => {
  const limited = (reset: number, other: Account = acc("work")) => snap([acc("default", { usage: use(100, 5, reset) }), other]);

  it("warns once with a switch action that posts the switch", async () => {
    fake.snapshot = limited(sec + 7200, acc("work", { usage: use(10, 20) }));
    fake.result = switched([]);
    await mountWatcher();
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]).toMatchObject({
      kind: "warning",
      title: "default@x.com reached its 5-hour limit",
      body: "It resets in 2h 0m. work@x.com has used 5h 10%, week 20%.",
      action: { label: "Switch to work@x.com" },
    });
    await act(async () => toasts()[0].action?.run());
    await settle();
    expect(fake.posts).toEqual([{ path: "/api/accounts/switch", body: { name: "work" } }]);
  });

  it("says when the other account has no usage yet, and does not repeat for the same reset", async () => {
    fake.snapshot = limited(sec + 7300);
    await mountWatcher();
    expect(toasts()[0].body).toMatch(/work@x\.com has no usage seen yet\.$/);
    useToasts.setState({ toasts: [] });
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["accounts"] });
    });
    await settle();
    expect(toasts()).toEqual([]);
  });

  it("shows nothing without another usable account", async () => {
    fake.snapshot = snap([acc("default", { usage: use(100, 5, sec + 7400) }), acc("work", { email: "" })]);
    await mountWatcher();
    expect(toasts()).toEqual([]);
  });

  it("shows nothing after the reset time", async () => {
    fake.snapshot = limited(sec - 10);
    await mountWatcher();
    expect(toasts()).toEqual([]);
  });
});
