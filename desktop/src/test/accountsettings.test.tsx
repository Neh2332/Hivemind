import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { on } from "@/lib/bus";
import { useDialogs } from "@/lib/dialogs";
import { queryClient } from "@/lib/queries";
import { useToasts } from "@/lib/toast";
import type { Account, AccountsSnapshot, TerminalInfo } from "@/lib/types";
import { useApp } from "@/store";
import { AccountsSection } from "@/views/AccountsSection";
import { SettingsView } from "@/views/SettingsView";
import { FIXTURES } from "./fixtures";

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

const snap = (accounts: Account[], over: Partial<AccountsSnapshot> = {}): AccountsSnapshot => ({
  active: "default",
  home: "C:/u/.claude",
  env_override: false,
  accounts,
  running: [],
  ...over,
});

const info: TerminalInfo = {
  id: "t1",
  workspace: "demo",
  kind: "command",
  title: "Log in: work",
  argv: [],
  rows: 24,
  cols: 80,
  created: 1,
  alive: true,
  exit_code: null,
  error: "",
  remote_control: false,
};

class FakeApi extends ApiClient {
  calls: { method: string; path: string; body: unknown }[] = [];
  snapshot = snap([acc("default"), acc("work")]);
  failWith: ApiError | null = null;
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "GET" && path === "/api/accounts") return structuredClone(this.snapshot) as T;
    if (method === "GET") {
      for (const [re, value] of FIXTURES) if (re.test(path.split("?")[0])) return structuredClone(value) as T;
      throw new Error(`no fixture for ${path}`);
    }
    this.calls.push({ method, path, body });
    if (this.failWith) throw this.failWith;
    if (path === "/api/accounts/switch") return { active: "work", restarted: [], failed: [], snapshot: snap(this.snapshot.accounts, { active: "work" }) } as T;
    if (path.endsWith("/login")) return info as T;
    return { ok: true } as T;
  }
}

let fake: FakeApi;
const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
const show = async (s: AccountsSnapshot = fake.snapshot) => {
  fake.snapshot = s;
  render(
    <QueryClientProvider client={queryClient}>
      <AccountsSection />
    </QueryClientProvider>,
  );
  await settle();
};
const click = async (name: string, index = 0) => {
  fireEvent.click(screen.getAllByRole("button", { name })[index]);
  await settle();
};
const answer = async (value: string | null) => {
  await act(async () => {
    useDialogs.getState().confirm?.resolve(value);
  });
  await settle();
};
const posts = () => fake.calls.map((c) => `${c.method} ${c.path}`);

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  useApp.setState({ slug: "demo" });
  useToasts.setState({ toasts: [] });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useDialogs.setState({ confirm: null });
});

describe("AccountsSection", () => {
  it("shows label, name, dir and a status word with a symbol for every state", async () => {
    await show(
      snap([
        acc("default"),
        acc("a"),
        acc("b", { email: "", problems: ["Not logged in yet."] }),
        acc("c", { exists: false, problems: ["Folder missing."] }),
        acc("d", { problems: ["A link points elsewhere."] }),
      ]),
    );
    expect(screen.getByText("default · C:/u/.claude-default")).toBeTruthy();
    expect(screen.getByText("a@x.com")).toBeTruthy();
    for (const w of ["● Active", "✓ Ready", "⚠ Not logged in", "⚠ Folder missing", "⚠ Needs repair"]) expect(screen.getByText(w)).toBeTruthy();
    expect(screen.getByText("⚠ Needs repair").getAttribute("title")).toBe("A link points elsewhere.");
    expect(screen.getByText(/Chats, Claude's memory, plans, plugins, skills, agents and commands are shared, and every account reads your CLAUDE.md/)).toBeTruthy();
  });

  it("marks the default folder when CLAUDE_CONFIG_DIR sets it", async () => {
    await show(snap([acc("default")], { env_override: true }));
    expect(screen.getByText(/\(from CLAUDE_CONFIG_DIR\)/)).toBeTruthy();
  });

  it("switches with one click on Use and hides it on the active account", async () => {
    await show();
    expect(screen.getAllByRole("button", { name: "Use" })).toHaveLength(1);
    await click("Use");
    expect(fake.calls).toEqual([{ method: "POST", path: "/api/accounts/switch", body: { name: "work" } }]);
    expect(useDialogs.getState().confirm).toBeNull();
  });

  it("logs in with the current workspace and attaches the terminal", async () => {
    const attached: TerminalInfo[] = [];
    const off = on("terminal:attach", (t) => attached.push(t));
    await show();
    await click("Log in again", 1);
    off();
    expect(fake.calls).toEqual([{ method: "POST", path: "/api/accounts/work/login", body: { slug: "demo" } }]);
    expect(attached).toEqual([info]);
  });

  it("disables Log in again without a workspace and says why", async () => {
    useApp.setState({ slug: null });
    await show();
    for (const b of screen.getAllByRole("button", { name: "Log in again" })) {
      expect((b as HTMLButtonElement).disabled).toBe(true);
      expect(b.getAttribute("title")).toBe("Open a workspace first");
    }
  });

  it("renames through a prompt and shows the detail of a 409", async () => {
    await show();
    await click("Rename…");
    expect(useDialogs.getState().confirm?.title).toBe("Rename work");
    fake.failWith = new ApiError(409, "There is already an account named other.");
    await answer("other");
    expect(fake.calls).toEqual([{ method: "POST", path: "/api/accounts/work/rename", body: { new_name: "other" } }]);
    expect(useToasts.getState().toasts.some((t) => t.body?.includes("There is already an account named other."))).toBe(true);
  });

  it("confirms before removing and deletes the account", async () => {
    await show();
    await click("Remove…");
    const dlg = useDialogs.getState().confirm;
    expect(dlg?.title).toBe("Remove work@x.com?");
    expect(dlg?.body).toContain("The folder C:/u/.claude-work and its login stay");
    await answer("");
    expect(posts()).toEqual(["DELETE /api/accounts/work"]);
  });

  it("hides Remove and Rename on default and disables Remove on the active account", async () => {
    await show(snap([acc("default"), acc("work")], { active: "work" }));
    expect(screen.getAllByRole("button", { name: "Remove…" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Rename…" })).toHaveLength(1);
    const remove = screen.getByRole("button", { name: "Remove…" }) as HTMLButtonElement;
    expect(remove.disabled).toBe(true);
    expect(remove.getAttribute("title")).toBe("Switch to another account first");
  });

  it("shows Repair only for an account that needs it and posts repair", async () => {
    await show(snap([acc("default"), acc("work", { problems: ["A link points elsewhere."] }), acc("b", { email: "", problems: ["Not logged in yet."] })]));
    expect(screen.getAllByRole("button", { name: "Repair" })).toHaveLength(1);
    await click("Repair");
    expect(posts()).toEqual(["POST /api/accounts/work/repair"]);
  });

  it("adds an account and opens its login", async () => {
    await show();
    await click("Add account…");
    expect(useDialogs.getState().confirm?.title).toBe("Add a Claude account");
    await answer("extra");
    expect(posts()).toEqual(["POST /api/accounts", "POST /api/accounts/extra/login"]);
    expect(fake.calls[0].body).toEqual({ name: "extra" });
  });

  it("keeps Claude accounts in the Accounts section and GitHub in Integrations", async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <SettingsView />
      </QueryClientProvider>,
    );
    await settle();
    const accounts = screen.getByRole("heading", { level: 2, name: "Accounts" }).closest("section")!;
    expect([...accounts.querySelectorAll("h3")].map((h) => h.textContent)).toEqual(["Claude accounts"]);
    const integrations = screen.getByRole("heading", { level: 2, name: "Integrations" }).closest("section")!;
    expect([...integrations.querySelectorAll("h3")].map((h) => h.textContent)).toEqual(["GitHub"]);
  });
});
