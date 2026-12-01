import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { Toasts } from "@/components/Toasts";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { useDialogs } from "@/lib/dialogs";
import { type SyncState, useScmBusy } from "@/lib/gitsync";
import { queryClient } from "@/lib/queries";
import { type Pull, useScmNav } from "@/lib/scm";
import { LiveStream, setStream } from "@/lib/stream";
import { useToasts } from "@/lib/toast";
import { useApp } from "@/store";
import { GitView } from "@/views/GitView";
import { axeViolations } from "./a11y";
import { FIXTURES, SYNC } from "./fixtures";

class FakeApi extends ApiClient {
  calls: { method: string; path: string; body: unknown }[] = [];
  extra: [RegExp, unknown][] = [];
  delay = 0;
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    this.calls.push({ method, path, body });
    const bare = path.split("?")[0];
    if (method !== "GET") {
      if (this.delay) await new Promise((r) => setTimeout(r, this.delay));
      if (bare.endsWith("/remote/push") && this.pushError) throw new ApiError(409, this.pushError);
      const message = bare.endsWith("/remote/push") ? "Pushed 2 commits to origin/main." : bare.endsWith("/remote/pull") ? "Pulled 1 commit from origin/main." : "done";
      return { ok: true, message } as T;
    }
    for (const [re, value] of [...this.extra, ...FIXTURES]) if (re.test(bare)) return structuredClone(value) as T;
    throw new Error(`no fixture for ${path}`);
  }
  pushError = "";
}

let fake: FakeApi;

const sync = (over: Partial<SyncState> = {}): SyncState => ({ ...(SYNC as unknown as SyncState), ...over });
const useSync = (over: Partial<SyncState>) => {
  fake.extra = [[/\/git\/sync$/, sync(over)], ...fake.extra.filter(([re]) => !re.test("/git/sync"))];
};

const settle = (ms = 60) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

const click = async (el: HTMLElement) => {
  await act(async () => {
    fireEvent.click(el);
    await new Promise((r) => setTimeout(r, 20));
  });
};

const posts = () => fake.calls.filter((c) => c.method !== "GET").map((c) => c.path.replace(/^.*\/api\/ws\/demo\/(git|github)/, ""));
const gets = (re: RegExp) => fake.calls.filter((c) => c.method === "GET" && re.test(c.path));
const toasts = () => useToasts.getState().toasts;
const header = () => within(document.querySelector(".view-header") as HTMLElement);
const primaries = () => [...document.querySelectorAll(".view-header .btn.primary")].map((b) => b.textContent?.trim());

const pull = (over: Partial<Pull> = {}): Pull => ({
  number: 7,
  title: "Dark mode",
  state: "open",
  draft: false,
  author: "me",
  head: "main",
  base: "main",
  created: "",
  updated: "",
  url: "",
  review_decision: "",
  additions: 0,
  deletions: 0,
  changed_files: 1,
  labels: [],
  checks: { passed: 0, failed: 0, pending: 0, total: 0 },
  cross_repo: false,
  head_owner: "me",
  ...over,
});

async function open(over: Partial<SyncState> | null = {}) {
  if (over) useSync(over);
  render(
    <QueryClientProvider client={queryClient}>
      <GitView />
      <Dialogs />
      <Toasts />
    </QueryClientProvider>,
  );
  await settle(100);
}

const typeMessage = (text = "Add dark mode") => fireEvent.change(screen.getByPlaceholderText(/Message \(Ctrl\+Enter/), { target: { value: text } });

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  setStream(new LiveStream(fake));
  Element.prototype.scrollIntoView = vi.fn();
  useApp.setState({ slug: "demo", view: "git" });
  useScmBusy.setState({ op: null });
  useToasts.setState({ toasts: [] });
  useDialogs.setState({ confirm: null, newPr: null });
  useScmNav.setState({ pr: null, tab: "pulls" });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.restoreAllMocks();
});

describe("header sync state", () => {
  it("ahead shows the words and Push 2 commits as the one primary", async () => {
    await open({ ahead: 2 });
    expect(header().getByText("↑ 2 to push")).toBeTruthy();
    expect(primaries()).toEqual(["Push 2 commits"]);
    await click(header().getByRole("button", { name: "Push 2 commits" }));
    expect(posts()).toEqual(["/remote/push"]);
  });

  it("an unpublished branch offers Publish branch", async () => {
    await open({ upstream: "", ahead: 2 });
    expect(header().getByText("○ Not published")).toBeTruthy();
    expect(primaries()).toEqual(["Publish branch"]);
    await click(header().getByRole("button", { name: "Publish branch" }));
    expect(posts()).toEqual(["/remote/push"]);
  });

  it("an upstream that was deleted offers Publish branch", async () => {
    await open({ upstream_gone: true });
    expect(header().getByText("○ Upstream deleted")).toBeTruthy();
    expect(primaries()).toEqual(["Publish branch"]);
    expect((header().getByRole("button", { name: "Pull" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("diverged disables Push with the reason and makes Pull the primary", async () => {
    await open({ ahead: 1, behind: 2 });
    expect(header().getByText("↕ 1 to push, 2 to pull")).toBeTruthy();
    const push = header().getByRole("button", { name: "Push 1 commit" }) as HTMLButtonElement;
    expect(push.disabled).toBe(true);
    expect(push.title).toBe("Pull first, then push.");
    expect(primaries()).toEqual(["Pull 2"]);
    await click(header().getByRole("button", { name: "Pull 2" }));
    expect(posts()).toEqual(["/remote/pull"]);
  });

  it("an up to date branch has no sync primary", async () => {
    await open({ ahead: 0 });
    expect(header().getByText("✓ Up to date")).toBeTruthy();
    expect(primaries()).toEqual([]);
  });

  it("the summary switches to the Changes tab", async () => {
    await open({ ahead: 2 });
    await click(screen.getByRole("tab", { name: /^Branches/ }));
    expect(document.querySelector(".scm-tabs [aria-selected='true']")?.textContent).toMatch(/^Branches/);
    await click(header().getByRole("button", { name: "↑ 2 to push" }));
    expect(document.querySelector(".scm-tabs [aria-selected='true']")?.textContent).toMatch(/^Changes/);
  });

  it("Fetch posts fetch", async () => {
    await open({ ahead: 0 });
    await click(header().getByRole("button", { name: "Fetch" }));
    expect(posts()).toEqual(["/remote/fetch"]);
  });
});

describe("blocked push", () => {
  const text = "fix tracks origin/main, which has a different name. Push it from a terminal.";

  it("has no Push primary, disables Commit and push and explains it in the banner", async () => {
    await open({ ahead: 1, push_blocked: text });
    expect(primaries().some((p) => p?.startsWith("Push"))).toBe(false);
    const push = header().getByRole("button", { name: "Push 1 commit" }) as HTMLButtonElement;
    expect(push.disabled).toBe(true);
    expect(push.title).toBe(text);
    typeMessage();
    const both = screen.getByRole("button", { name: "Commit and push" }) as HTMLButtonElement;
    expect(both.disabled).toBe(true);
    expect(both.title).toBe(text);
    expect(screen.getByText(/Push it from a terminal\.$/)).toBeTruthy();
  });

  it("the commit toast shows the text and offers no Push", async () => {
    await open({ ahead: 1, push_blocked: text });
    typeMessage();
    await click(screen.getByRole("button", { name: "Commit" }));
    await settle();
    const t = toasts().at(-1)!;
    expect(t.title).toBe("Committed on main. Not pushed yet.");
    expect(t.body).toBe(text);
    expect(t.action).toBeUndefined();
  });
});

describe("no remote and detached HEAD", () => {
  it("Add a remote opens the remotes tab", async () => {
    await open({ remotes: [], remote: "", upstream: "", push_remote: "", push_ref: "" });
    expect(header().getByText("! No remote")).toBeTruthy();
    expect(primaries()).toEqual(["Add a remote"]);
    expect((header().getByRole("button", { name: "Fetch" }) as HTMLButtonElement).disabled).toBe(true);
    expect((header().getByRole("button", { name: "Create pull request" }) as HTMLButtonElement).disabled).toBe(true);
    await click(header().getByRole("button", { name: "Add a remote" }));
    expect(document.querySelector(".scm-tabs [aria-selected='true']")?.textContent).toMatch(/^Stashes, tags and remotes/);
  });

  it("the commit toast says the commit stays on this computer", async () => {
    await open({ remotes: [], remote: "", upstream: "", push_remote: "", push_ref: "" });
    typeMessage();
    await click(screen.getByRole("button", { name: "Commit" }));
    await settle();
    const t = toasts().at(-1)!;
    expect(t.title).toBe("Committed on main.");
    expect(t.body).toBe("This repository has no remote, so the commit stays on this computer.");
    expect(t.action).toBeUndefined();
  });

  it("Create branch here prompts for a name and posts the branch", async () => {
    await open({ detached: true, branch: "", head: "abc1234", upstream: "" });
    expect(header().getByText("! Detached HEAD")).toBeTruthy();
    expect((header().getByRole("button", { name: "Push" }) as HTMLButtonElement).disabled).toBe(true);
    await click(header().getByRole("button", { name: "Create branch here" }));
    fireEvent.change(await screen.findByPlaceholderText("feature/settings-page"), { target: { value: "rescue" } });
    await click(screen.getByRole("button", { name: "Create and switch" }));
    expect(fake.calls.find((c) => c.method === "POST" && c.path.endsWith("/git/branch"))?.body).toEqual({ name: "rescue", switch: true });
  });

  it("Commit and push is disabled on a detached HEAD", async () => {
    await open({ detached: true, branch: "", head: "abc1234", upstream: "" });
    typeMessage();
    const b = screen.getByRole("button", { name: "Commit and push" }) as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    expect(b.title).toBe("You're not on a branch. Create a branch first, then push.");
  });
});

describe("branch menu", () => {
  const keyDown = (key: string) =>
    act(async () => {
      fireEvent.keyDown(document.activeElement!, { key });
      await new Promise((r) => setTimeout(r, 20));
    });

  it("arrowing through the branch menu never checks out", async () => {
    await open({ ahead: 0 });
    expect(screen.queryByRole("combobox", { name: "Current branch" })).toBeNull();
    await click(header().getByRole("button", { name: "Branch: main" }));
    const menu = screen.getByRole("menu");
    expect([...menu.querySelectorAll('[role^="menuitem"]')].map((i) => i.textContent)).toEqual(["main", "feature/dark", "New branch…"]);
    for (const key of ["ArrowDown", "ArrowDown", "ArrowUp", "End", "Home"]) await keyDown(key);
    await keyDown("Escape");
    await settle();
    expect(posts()).toEqual([]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("choosing a branch checks it out", async () => {
    await open({ ahead: 0 });
    await click(header().getByRole("button", { name: "Branch: main" }));
    expect(screen.getByRole("menuitemradio", { name: "main" }).getAttribute("aria-checked")).toBe("true");
    await click(screen.getByRole("menuitemradio", { name: "feature/dark" }));
    await click(await screen.findByRole("button", { name: "Switch" }));
    await settle();
    expect(fake.calls.find((c) => c.method === "POST" && c.path.endsWith("/git/checkout"))?.body).toEqual({ name: "feature/dark" });
  });

  it("choosing the current branch does nothing and New branch prompts", async () => {
    await open({ ahead: 0 });
    await click(header().getByRole("button", { name: "Branch: main" }));
    await click(screen.getByRole("menuitemradio", { name: "main" }));
    await settle();
    expect(posts()).toEqual([]);
    await click(header().getByRole("button", { name: "Branch: main" }));
    await click(screen.getByRole("menuitem", { name: "New branch…" }));
    expect(await screen.findByPlaceholderText("feature/settings-page")).toBeTruthy();
  });
});

describe("commit", () => {
  it("posts commit and shows the not pushed toast, then Push posts push", async () => {
    await open({ ahead: 2 });
    typeMessage();
    await click(screen.getByRole("button", { name: "Commit" }));
    await settle();
    expect(fake.calls.find((c) => c.path.endsWith("/git/commit"))?.body).toEqual({ message: "Add dark mode", all: false, amend: false });
    expect(await screen.findByText("Committed on main. Not pushed yet.")).toBeTruthy();
    expect(screen.getByText("Push sends it to origin/main.")).toBeTruthy();
    expect((screen.getByPlaceholderText(/Message \(Ctrl\+Enter/) as HTMLTextAreaElement).value).toBe("");
    await click(document.querySelector(".toast-action") as HTMLElement);
    expect(posts()).toEqual(["/commit", "/remote/push"]);
  });

  it("Ctrl+Enter commits without pushing", async () => {
    await open({ ahead: 2 });
    typeMessage();
    await act(async () => {
      fireEvent.keyDown(screen.getByPlaceholderText(/Message \(Ctrl\+Enter/), { key: "Enter", ctrlKey: true });
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(posts()).toEqual(["/commit"]);
  });

  it("Commit and push posts commit and then push", async () => {
    await open({ ahead: 0 });
    typeMessage();
    await click(screen.getByRole("button", { name: "Commit and push" }));
    await settle();
    expect(posts()).toEqual(["/commit", "/remote/push"]);
    expect(toasts().map((t) => t.title)).toContain("Pushed 2 commits to origin/main.");
  });

  it("an unpublished branch says Commit and publish", async () => {
    await open({ upstream: "", ahead: 1 });
    typeMessage();
    await click(screen.getByRole("button", { name: "Commit and publish" }));
    await settle();
    expect(posts()).toEqual(["/commit", "/remote/push"]);
  });

  it("Commit and push is disabled while diverged, with the reason", async () => {
    await open({ ahead: 1, behind: 1 });
    typeMessage();
    const b = screen.getByRole("button", { name: "Commit and push" }) as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    expect(b.title).toBe("Pull first, then push.");
  });

  it("a failed push after Commit and push still clears the message so a second click cannot commit again", async () => {
    fake.pushError = "Couldn't reach origin.";
    await open({ ahead: 1 });
    typeMessage();
    await click(screen.getByRole("button", { name: "Commit and push" }));
    await settle();
    expect(posts()).toEqual(["/commit", "/remote/push"]);
    expect((screen.getByPlaceholderText(/Message \(Ctrl\+Enter/) as HTMLTextAreaElement).value).toBe("");
    expect(toasts().map((t) => t.title)).toContain("Committed on main. Not pushed yet.");
  });

  it("Commit and push is disabled while Amend is ticked", async () => {
    await open({ ahead: 0 });
    typeMessage();
    const b = screen.getByRole("button", { name: "Commit and push" }) as HTMLButtonElement;
    expect(b.disabled).toBe(false);
    await click(screen.getByRole("checkbox", { name: "Amend the last commit" }));
    expect(b.disabled).toBe(true);
    expect(b.title).toBe("Amending rewrites the last commit. Push it from a terminal if it was already pushed.");
  });

  it("a rejected push after Commit and push offers Pull first", async () => {
    fake.pushError = "Push rejected: origin/main has commits you don't have. Pull them first, then push again.\n\nremote: x";
    await open({ ahead: 0 });
    typeMessage();
    await click(screen.getByRole("button", { name: "Commit and push" }));
    await settle();
    expect(await screen.findByText("Pull first?")).toBeTruthy();
    fake.pushError = "";
    await click(screen.getByRole("button", { name: "Pull and push" }));
    await settle();
    expect(posts()).toEqual(["/commit", "/remote/push", "/remote/pull", "/remote/push"]);
  });
});

describe("sync banner", () => {
  it("shows the detail and lists the outgoing commits after Show commits", async () => {
    await open({ ahead: 2 });
    expect(screen.getByText("2 commits on main aren't on origin/main yet.")).toBeTruthy();
    expect(screen.queryByText("Add dark mode")).toBeNull();
    await click(screen.getByRole("button", { name: "Show commits" }));
    expect(screen.getByText("Will be pushed (2)")).toBeTruthy();
    expect(screen.getByText("Add dark mode")).toBeTruthy();
    expect(screen.getByText("Fix toggle")).toBeTruthy();
  });

  it("appears when Claude commits in the terminal and sync is refreshed", async () => {
    await open({ ahead: 0, outgoing: [] });
    expect(document.querySelector(".sync-banner")).toBeNull();
    useSync({ ahead: 1, outgoing: [SYNC.outgoing[0]] as never });
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["git-sync", "demo"] });
    });
    await waitFor(() => expect(document.querySelector(".sync-banner")).toBeTruthy());
    expect(screen.getByText("1 commit on main aren't on origin/main yet.")).toBeTruthy();
  });

  it("incoming commits are listed for a behind branch", async () => {
    await open({ ahead: 0, behind: 1, incoming: [SYNC.outgoing[1]] as never });
    await click(screen.getByRole("button", { name: "Show commits" }));
    expect(screen.getByText("Will be pulled (1)")).toBeTruthy();
    expect(screen.getByText("Fix toggle")).toBeTruthy();
  });
});

describe("busy store", () => {
  it("disables every header button while a push runs and sends one request", async () => {
    fake.delay = 80;
    await open({ ahead: 2 });
    await act(async () => {
      fireEvent.click(header().getByRole("button", { name: "Push 2 commits" }));
      await new Promise((r) => setTimeout(r, 15));
    });
    for (const name of ["Fetch", "Pull", "Pushing…", "Create pull request"])
      expect((header().getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      fireEvent.click(header().getByRole("button", { name: "Pushing…" }));
      fireEvent.click(header().getByRole("button", { name: "Pull" }));
    });
    await settle(150);
    expect(posts()).toEqual(["/remote/push"]);
    expect((header().getByRole("button", { name: "Fetch" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a pending commit disables Commit and push too", async () => {
    await open({ ahead: 0 });
    typeMessage();
    act(() => useScmBusy.setState({ op: "pull" }));
    expect((screen.getByRole("button", { name: "Commit and push" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Commit" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("page tabs", () => {
  it("Source control is selected and Pull requests switches the view", async () => {
    await open({ ahead: 0 });
    const tabs = within(screen.getByRole("tablist", { name: "GitHub sections" }));
    expect(tabs.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Source control", "Pull requests", "Actions"]);
    expect(tabs.getByRole("tab", { name: "Source control" }).getAttribute("aria-selected")).toBe("true");
    expect(tabs.getByRole("tab", { name: "Pull requests" }).getAttribute("aria-selected")).toBe("false");
    await click(tabs.getByRole("tab", { name: "Pull requests" }));
    expect(useApp.getState().view).toBe("github");
    expect(useScmNav.getState().tab).toBe("pulls");
  });

  it("picking Actions from Source control lands on Actions", async () => {
    await open({ ahead: 0 });
    await click(within(screen.getByRole("tablist", { name: "GitHub sections" })).getByRole("tab", { name: "Actions" }));
    expect(useApp.getState().view).toBe("github");
    expect(useScmNav.getState().tab).toBe("actions");
  });
});

describe("pull request button", () => {
  it("View pull request opens the cached pull request in the GitHub view", async () => {
    queryClient.setQueryData(["gh-pulls", "demo", "open", "main"], { pulls: [pull()], error: "" });
    await open({ ahead: 0 });
    await click(header().getByRole("button", { name: "View pull request #7" }));
    expect(useScmNav.getState().pr).toBe(7);
    expect(useApp.getState().view).toBe("github");
    expect(header().queryByRole("button", { name: "Create pull request" })).toBeNull();
  });

  it("finds the pull request in the cached open list too", async () => {
    queryClient.setQueryData(["gh-pulls", "demo", "open", ""], { pulls: [pull({ number: 9 }), pull({ number: 3, head: "other" })], error: "" });
    await open({ ahead: 0 });
    expect(header().getByRole("button", { name: "View pull request #9" })).toBeTruthy();
  });

  it("Create pull request opens the dialog with the head", async () => {
    await open({ ahead: 2 });
    await click(header().getByRole("button", { name: "Create pull request" }));
    expect(useDialogs.getState().newPr).toEqual({ head: "main" });
    expect(await screen.findByText(/Open a pull request/)).toBeTruthy();
  });

  it("is the primary on a feature branch that is up to date", async () => {
    await open({ branch: "feature/x", upstream: "origin/feature/x", ahead: 0 });
    expect(primaries()).toEqual(["Create pull request"]);
  });

  it("Source control never calls gh by itself, and Refresh looks the branch up when gh is signed in", async () => {
    queryClient.setQueryData(["gh-account"], { available: true, logged_in: true, user: "me", detail: "" });
    await open({ ahead: 2 });
    expect(fake.calls.filter((c) => /\/github\//.test(c.path))).toEqual([]);
    await click(header().getByTitle("Refresh"));
    expect(gets(/\/github\/pulls\?state=open&head=main$/)).toHaveLength(1);
  });

  it("Refresh does not call gh when gh is not signed in", async () => {
    await open({ ahead: 2 });
    await click(header().getByTitle("Refresh"));
    expect(fake.calls.filter((c) => /\/github\//.test(c.path))).toEqual([]);
  });
});

describe("branches tab", () => {
  const refs = (branches: unknown[]) => [
    /\/git\/refs$/,
    {
      current: "main",
      detached: false,
      head: "a".repeat(40),
      branches,
      tags: [],
      remotes: [{ name: "origin", url: "https://github.com/me/app.git" }],
      stashes: [],
      operation: "",
    },
  ];
  const row = (name: string, over: Record<string, unknown>) => ({ name, remote: false, current: false, upstream: "", track: "", date: "1 hour ago", subject: "x", ...over });

  it("shows words with a symbol in the Tracks column", async () => {
    await open({ ahead: 2 });
    await click(screen.getByRole("tab", { name: /^Branches/ }));
    expect(screen.getByText("↑ 1 to push")).toBeTruthy();
    expect(screen.getByText("○ Not published")).toBeTruthy();
    expect(screen.queryByText("[ahead 1]")).toBeNull();
  });

  it("shows behind, diverged, gone and up to date rows", async () => {
    fake.extra = [
      refs([
        row("main", { current: true, upstream: "origin/main", track: "[behind 2]" }),
        row("a", { upstream: "origin/a", track: "[ahead 1, behind 3]" }),
        row("b", { upstream: "origin/b", track: "[gone]" }),
        row("c", { upstream: "origin/c" }),
        row("origin/main", { remote: true }),
      ]) as [RegExp, unknown],
    ];
    await open({ ahead: 0 });
    await click(screen.getByRole("tab", { name: /^Branches/ }));
    const table = within(document.querySelector("table") as HTMLElement);
    for (const text of ["↓ 2 to pull", "↑ 1 to push · ↓ 3 to pull", "○ Upstream deleted", "✓ Up to date"]) expect(table.getByText(text)).toBeTruthy();
  });

  it("the Publish menu item posts publish for an unpublished current branch", async () => {
    fake.extra = [refs([row("main", { current: true })]) as [RegExp, unknown]];
    await open({ upstream: "", ahead: 1 });
    await click(screen.getByRole("tab", { name: /^Branches/ }));
    await click(screen.getByTitle("Actions for main"));
    await click(screen.getByRole("menuitem", { name: "Publish (push and track)" }));
    expect(posts()).toEqual(["/publish"]);
  });

  it("the Publish menu item is offered again when the upstream is gone", async () => {
    fake.extra = [refs([row("main", { current: true, upstream: "origin/main", track: "[gone]" })]) as [RegExp, unknown]];
    await open({ upstream_gone: true });
    await click(screen.getByRole("tab", { name: /^Branches/ }));
    await click(screen.getByTitle("Actions for main"));
    expect(screen.getByRole("menuitem", { name: "Publish (push and track)" })).toBeTruthy();
  });

  it("a tracked branch has no Publish item", async () => {
    await open({ ahead: 0 });
    await click(screen.getByRole("tab", { name: /^Branches/ }));
    await click(screen.getAllByTitle(/^Actions for /)[0]);
    expect(screen.queryByRole("menuitem", { name: "Publish (push and track)" })).toBeNull();
  });
});

describe("accessibility", () => {
  const status = (changes: unknown[]) => [
    /\/git\/status$/,
    { ...(FIXTURES.find(([re]) => re.test("/api/ws/demo/git/status"))![1] as object), changes },
  ];

  it("git has no axe violations on any tab", async () => {
    await open({ ahead: 2 });
    for (const name of [/^Changes/, /^History/, /^Branches/, /^Compare/, /^Stashes/]) {
      await click(screen.getByRole("tab", { name }));
      await settle(80);
      expect(await axeViolations(document.body), String(name)).toEqual([]);
    }
  }, 30_000);

  it("tabs are a tablist with arrow keys", async () => {
    await open({ ahead: 0 });
    const list = screen.getByRole("tablist", { name: "Source control" });
    const tabs = within(list).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent?.replace(/\d+$/, ""))).toEqual(["Changes", "History", "Branches", "Compare", "Stashes, tags and remotes"]);
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1, -1, -1]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    tabs[0].focus();
    await act(async () => {
      fireEvent.keyDown(tabs[0], { key: "ArrowRight" });
      await new Promise((r) => setTimeout(r, 20));
    });
    const history = screen.getByRole("tab", { name: "History" });
    expect(document.activeElement).toBe(history);
    expect(history.getAttribute("aria-selected")).toBe("true");
    await act(async () => {
      fireEvent.keyDown(history, { key: "End" });
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(document.activeElement?.textContent).toMatch(/^Stashes, tags and remotes/);
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(document.activeElement?.textContent).toMatch(/^Changes/);
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: "Home" });
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(document.activeElement?.textContent).toMatch(/^Changes/);
  });

  it("a changed file opens its diff from the keyboard", async () => {
    await open({ ahead: 0 });
    const file = screen.getByRole("button", { name: "Show changes in src/app.py, Modified" });
    expect(file.tagName).toBe("BUTTON");
    file.focus();
    await click(file);
    await settle();
    expect(file.getAttribute("aria-current")).toBe("true");
    expect(file.hasAttribute("aria-pressed")).toBe(false);
    expect(document.querySelector(".diff, .dv, [class*=diff]")).toBeTruthy();
  });

  it("row actions include the item name", async () => {
    fake.extra = [status([
      { path: "src/app.py", orig: "", index: "M", work: " ", staged: true, unstaged: false, untracked: false, conflicted: false },
      { path: "README.md", orig: "", index: " ", work: "M", staged: false, unstaged: true, untracked: false, conflicted: false },
    ]) as [RegExp, unknown]];
    await open({ ahead: 0 });
    for (const name of ["Unstage src/app.py", "Stage README.md", "Discard changes to README.md"]) expect(screen.getByRole("button", { name })).toBeTruthy();
    await click(screen.getByRole("tab", { name: /^Branches/ }));
    expect(screen.getByRole("button", { name: "Switch to feature/dark" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Actions for feature/dark" })).toBeTruthy();
    await click(screen.getByRole("tab", { name: /^Stashes/ }));
    for (const name of ["Apply stash@{0}", "Pop stash@{0}", "Drop stash@{0}", "Delete tag v1.0", "Remove remote origin"]) expect(screen.getByRole("button", { name })).toBeTruthy();
  });

  it("a failed git action names what failed", async () => {
    fake.extra = [status([{ path: "README.md", orig: "", index: " ", work: "M", staged: false, unstaged: true, untracked: false, conflicted: false }]) as [RegExp, unknown]];
    const real = fake.request.bind(fake);
    vi.spyOn(fake, "request").mockImplementation(async (method, path, body) => {
      if (method === "POST" && path.endsWith("/git/stage")) throw new ApiError(409, "index.lock exists");
      return real(method, path, body);
    });
    await open({ ahead: 0 });
    await click(screen.getByRole("button", { name: "Stage README.md" }));
    await settle();
    expect(toasts().map((t) => [t.kind, t.title, t.body])).toEqual([["error", "Couldn't stage the file", "index.lock exists"]]);
  });

  it("a clean working tree shows the empty state", async () => {
    fake.extra = [status([]) as [RegExp, unknown]];
    await open({ ahead: 0 });
    expect(screen.getByRole("heading", { level: 2, name: "No changes" })).toBeTruthy();
    expect(screen.getByText("The working tree is clean. Edit a file, or ask Claude to, and the change shows up here.")).toBeTruthy();
  });

  it("a status error shows an alert with Try again", async () => {
    const failing = fake.request.bind(fake);
    vi.spyOn(fake, "request").mockImplementation(async (method, path, body) => {
      if (path.endsWith("/git/status")) throw new ApiError(500, "git broke");
      return failing(method, path, body);
    });
    await open(null);
    const alert = await waitFor(() => screen.getByRole("heading", { name: "Couldn't read the repository" }).closest('[role="alert"]') as HTMLElement, { timeout: 4000 });
    expect(alert.textContent).toContain("git broke");
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("history commits are buttons that show which one is open", async () => {
    await open({ ahead: 0 });
    await click(screen.getByRole("tab", { name: "History" }));
    await settle(80);
    const rows = [screen.getByRole("button", { name: /^Latest change/ }), screen.getByRole("button", { name: /^Older change/ })];
    expect(rows[0].getAttribute("aria-current")).toBe("true");
    await click(rows[1]);
    expect(rows[1].getAttribute("aria-current")).toBe("true");
    expect(rows[0].hasAttribute("aria-current")).toBe(false);
  });

  it("each changed file names its change type", async () => {
    const change = (path: string, over: object) => ({ path, orig: "", index: " ", work: " ", staged: false, unstaged: true, untracked: false, conflicted: false, ...over });
    fake.extra = [
      status([
        change("a.py", { work: "M" }),
        change("b.py", { index: "A", staged: true, unstaged: false }),
        change("c.py", { work: "D" }),
        change("d.py", { work: "?", untracked: true, unstaged: false }),
        change("e.py", { orig: "old.py", index: "R", staged: true, unstaged: false }),
        change("f.py", { work: "X" }),
      ]) as [RegExp, unknown],
    ];
    await open({ ahead: 0 });
    for (const name of ["a.py, Modified", "b.py, Added", "c.py, Deleted", "d.py, Untracked", "e.py, Renamed", "f.py, Changed"])
      expect(screen.getByRole("button", { name: `Show changes in ${name}` })).toBeTruthy();
  });

  it("the stash list shows which stash is open", async () => {
    await open({ ahead: 0 });
    await click(screen.getByRole("tab", { name: /^Stashes/ }));
    await settle(80);
    const row = screen.getByRole("button", { name: /^On main: wip/ });
    await click(row);
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(row.hasAttribute("aria-pressed")).toBe(false);
  });
});
