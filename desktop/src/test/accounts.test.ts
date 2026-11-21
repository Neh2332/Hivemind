import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addAccount, leastUsed, limitHit, statusWord, switchAccount, usageHint } from "@/lib/accounts";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { on } from "@/lib/bus";
import { useDialogs } from "@/lib/dialogs";
import { queryClient } from "@/lib/queries";
import { useToasts } from "@/lib/toast";
import type { Account, AccountsSnapshot, AccountSwitchResult, TerminalInfo } from "@/lib/types";

const NOW = 1_795_000_000_000;
const sec = NOW / 1000;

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

describe("leastUsed", () => {
  it("counts an expired window and unknown usage as 0", () => {
    const s = snap([acc("default"), acc("a", { usage: use(60, 70) }), acc("b", { usage: use(90, 90, sec - 10) }), acc("c")]);
    expect(leastUsed(s, NOW)?.name).toBe("b");
  });

  it("skips not logged in, missing folder and full accounts", () => {
    const s = snap([acc("default"), acc("a", { email: "" }), acc("b", { exists: false }), acc("c", { usage: use(100, 0) })]);
    expect(leastUsed(s, NOW)).toBeNull();
  });

  it("keeps list order on ties and returns null with only the active account", () => {
    expect(leastUsed(snap([acc("default"), acc("a"), acc("b")]), NOW)?.name).toBe("a");
    expect(leastUsed(snap([acc("default")]), NOW)).toBeNull();
  });

  it("accepts the default account when another one is active", () => {
    expect(leastUsed(snap([acc("default", { email: "" }), acc("a")], { active: "a" }), NOW)?.name).toBe("default");
  });
});

describe("limitHit", () => {
  it("returns the window at 100% with a future reset", () => {
    expect(limitHit(acc("a", { usage: use(100, 5) }), NOW)).toBe("five_hour");
    expect(limitHit(acc("a", { usage: use(5, 100) }), NOW)).toBe("seven_day");
  });

  it("returns null after the reset and below 100%", () => {
    expect(limitHit(acc("a", { usage: use(100, 100, sec - 1) }), NOW)).toBeNull();
    expect(limitHit(acc("a", { usage: use(99, 99) }), NOW)).toBeNull();
    expect(limitHit(acc("a"), NOW)).toBeNull();
  });
});

describe("statusWord", () => {
  it("gives a symbol and a word for every state", () => {
    expect(statusWord(acc("default"), "default")).toBe("● Active");
    expect(statusWord(acc("a"), "default")).toBe("✓ Ready");
    expect(statusWord(acc("a", { email: "" }), "default")).toBe("⚠ Not logged in");
    expect(statusWord(acc("a", { exists: false }), "default")).toBe("⚠ Folder missing");
    expect(statusWord(acc("a", { problems: ["A link points elsewhere."] }), "default")).toBe("⚠ Needs repair");
    expect(statusWord(acc("a", { email: "", problems: ["Not logged in yet."] }), "default")).toBe("⚠ Not logged in");
  });
});

describe("usageHint", () => {
  it("shows usage, an expired window as 0%, and the problem states", () => {
    expect(usageHint(acc("work", { usage: use(41, 12) }), NOW, true)).toBe("Active · work · 5h 41% · week 12% (2h ago)");
    expect(usageHint(acc("work", { usage: use(41, 12, sec - 5) }), NOW)).toBe("work · 5h 0% · week 0% (2h ago)");
    expect(usageHint(acc("work"), NOW)).toBe("work · usage not seen yet");
    expect(usageHint(acc("work", { email: "" }), NOW)).toBe("work · ⚠ not logged in");
    expect(usageHint(acc("work", { exists: false }), NOW)).toBe("work · ⚠ folder missing");
  });
});

class FakeApi extends ApiClient {
  posts: { path: string; body: unknown }[] = [];
  snapshot = snap([acc("default"), acc("work")]);
  result: AccountSwitchResult | null = null;
  failWith: ApiError | null = null;
  gate: Promise<void> | null = null;
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "GET") return structuredClone(this.snapshot) as T;
    this.posts.push({ path, body });
    if (this.gate) await this.gate;
    if (this.failWith) throw this.failWith;
    if (path === "/api/accounts/switch") return structuredClone(this.result) as T;
    if (path.endsWith("/login")) return term("demo") as T;
    return { ok: true } as T;
  }
}

let fake: FakeApi;
let attached: TerminalInfo[];
let off: () => void;

const toasts = () => useToasts.getState().toasts;
const flush = () => new Promise((r) => setTimeout(r, 0));

const switched = (restarted: TerminalInfo[], failed: AccountSwitchResult["failed"] = []): AccountSwitchResult => ({
  active: "work",
  restarted,
  failed,
  snapshot: snap(fake.snapshot.accounts, { active: "work" }),
});

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  attached = [];
  off = on("terminal:attach", (t) => attached.push(t));
});

afterEach(() => {
  off();
  queryClient.clear();
  useDialogs.setState({ confirm: null });
  useToasts.setState({ toasts: [] });
});

describe("switchAccount", () => {
  it("posts without a confirm when Claude is idle", async () => {
    fake.snapshot = snap([acc("default"), acc("work")], { running: [{ slug: "demo", workspace: "Demo", term: "a", account: "default", busy: false }] });
    fake.result = switched([term("demo")]);
    expect(await switchAccount("work", "demo")).toBe(true);
    expect(useDialogs.getState().confirm).toBeNull();
    expect(fake.posts).toEqual([{ path: "/api/accounts/switch", body: { name: "work" } }]);
    expect(queryClient.getQueryData<AccountsSnapshot>(["accounts"])?.active).toBe("work");
    expect(toasts()[0]).toMatchObject({ kind: "success", title: "Switched to work@x.com", body: "Claude resumed in Demo." });
  });

  it("confirms with the busy workspaces and posts nothing when cancelled", async () => {
    fake.snapshot = snap([acc("default"), acc("work")], {
      running: [
        { slug: "demo", workspace: "Demo", term: "a", account: "default", busy: true },
        { slug: "other", workspace: "Other", term: "b", account: "default", busy: false },
      ],
    });
    const done = switchAccount("work", "demo");
    await flush();
    const dlg = useDialogs.getState().confirm;
    expect(dlg?.title).toBe("Switch Claude to work@x.com?");
    expect(dlg?.body).toBe("Claude restarts in Demo, Other and resumes the same chat on work@x.com.\n\nClaude is working in: Demo. A running turn stops.");
    expect(dlg?.confirmLabel).toBe("Switch");
    dlg?.resolve(null);
    expect(await done).toBe(false);
    expect(fake.posts).toEqual([]);
  });

  it("posts after the busy confirm is accepted", async () => {
    fake.snapshot = snap([acc("default"), acc("work")], { running: [{ slug: "demo", workspace: "Demo", term: "a", account: "default", busy: true }] });
    fake.result = switched([term("demo")]);
    const done = switchAccount("work", "demo");
    await flush();
    useDialogs.getState().confirm?.resolve("ok");
    expect(await done).toBe(true);
    expect(fake.posts).toHaveLength(1);
  });

  it("ignores a busy workspace that is already on the target account", async () => {
    fake.snapshot = snap([acc("default"), acc("work")], {
      running: [
        { slug: "demo", workspace: "Demo", term: "a", account: "work", busy: true },
        { slug: "other", workspace: "Other", term: "b", account: "default", busy: true },
      ],
    });
    fake.result = switched([term("other")]);
    const done = switchAccount("work", "demo");
    await flush();
    expect(useDialogs.getState().confirm?.body).toBe("Claude restarts in Other and resumes the same chat on work@x.com.\n\nClaude is working in: Other. A running turn stops.");
    useDialogs.getState().confirm?.resolve("ok");
    expect(await done).toBe(true);
  });

  it("asks nothing when the only busy workspace is already on the target account", async () => {
    fake.snapshot = snap([acc("default"), acc("work")], {
      running: [
        { slug: "demo", workspace: "Demo", term: "a", account: "work", busy: true },
        { slug: "other", workspace: "Other", term: "b", account: "default", busy: false },
      ],
    });
    fake.result = switched([term("other")]);
    expect(await switchAccount("work", "demo")).toBe(true);
    expect(useDialogs.getState().confirm).toBeNull();
  });

  it("attaches only the terminal of the current workspace", async () => {
    fake.result = switched([term("demo"), term("other")]);
    await switchAccount("work", "demo");
    expect(attached.map((t) => t.workspace)).toEqual(["demo"]);
    attached.length = 0;
    await switchAccount("work", null);
    expect(attached).toEqual([]);
  });

  it("says Claude uses the account from its next start when nothing restarted", async () => {
    fake.result = switched([]);
    await switchAccount("work", "demo");
    expect(toasts()[0].body).toBe("Claude uses this account from its next start.");
  });

  it("toasts each failed restart", async () => {
    fake.result = switched([], [{ workspace: "Demo", error: "too many terminals" }]);
    await switchAccount("work", "demo");
    expect(toasts().find((t) => t.kind === "error")).toMatchObject({ title: "Claude didn't restart in Demo", body: "too many terminals" });
  });

  it("shows the server text when it refuses", async () => {
    fake.failWith = new ApiError(409, "Log in to work first: Settings > Accounts > Log in again.");
    expect(await switchAccount("work", "demo")).toBe(false);
    expect(toasts()[0]).toMatchObject({ kind: "error", body: "Log in to work first: Settings > Accounts > Log in again." });
  });

  it("toasts Switching accounts when a second call arrives during a switch", async () => {
    let release = () => {};
    fake.gate = new Promise((r) => (release = r));
    fake.result = switched([]);
    const first = switchAccount("work", "demo");
    await flush();
    expect(await switchAccount("work", "demo")).toBe(false);
    expect(toasts()[0]).toMatchObject({ kind: "info", title: "Switching accounts…" });
    release();
    expect(await first).toBe(true);
    expect(fake.posts).toHaveLength(1);
  });

  it("says Already using when nothing would change", async () => {
    fake.snapshot = snap([acc("default"), acc("work")], { active: "work", running: [{ slug: "demo", workspace: "Demo", term: "a", account: "work", busy: true }] });
    expect(await switchAccount("work", "demo")).toBe(false);
    expect(toasts()[0]).toMatchObject({ kind: "info", title: "Already using work@x.com" });
    expect(fake.posts).toEqual([]);
    expect(useDialogs.getState().confirm).toBeNull();
  });

  it("switches when the active account matches but a manager runs on another one", async () => {
    fake.snapshot = snap([acc("default"), acc("work")], { active: "work", running: [{ slug: "demo", workspace: "Demo", term: "a", account: "default", busy: false }] });
    fake.result = switched([term("demo")]);
    expect(await switchAccount("work", "demo")).toBe(true);
  });
});

describe("addAccount", () => {
  const answer = async (value: string | null) => {
    await flush();
    useDialogs.getState().confirm?.resolve(value);
  };

  it("adds, then logs in with the slug and attaches the terminal", async () => {
    const done = addAccount("demo");
    await answer("work");
    expect(await done).toBe(true);
    expect(fake.posts).toEqual([
      { path: "/api/accounts", body: { name: "work" } },
      { path: "/api/accounts/work/login", body: { slug: "demo" } },
    ]);
    expect(attached.map((t) => t.workspace)).toEqual(["demo"]);
    expect(toasts().at(-1)).toMatchObject({ kind: "success", title: "Log in to work" });
  });

  it("posts no login without a workspace", async () => {
    const done = addAccount(null);
    await answer("work");
    expect(await done).toBe(true);
    expect(fake.posts).toEqual([{ path: "/api/accounts", body: { name: "work" } }]);
    expect(attached).toEqual([]);
    expect(toasts()[0]).toMatchObject({ title: "Added work", body: "Open a workspace, then click Log in again in Settings > Accounts." });
  });

  it("shows the detail of a 409", async () => {
    fake.failWith = new ApiError(409, "There is already an account named work.");
    const done = addAccount("demo");
    await answer("work");
    expect(await done).toBe(false);
    expect(toasts()[0]).toMatchObject({ kind: "error", body: "There is already an account named work." });
    expect(attached).toEqual([]);
  });

  it("rejects a bad name before posting", async () => {
    const done = addAccount("demo");
    await answer("Work Account");
    expect(await done).toBe(false);
    expect(fake.posts).toEqual([]);
    expect(toasts()[0].kind).toBe("error");
  });
});
