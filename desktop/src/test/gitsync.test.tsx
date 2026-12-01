import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChipsInput } from "@/components/ChipsInput";
import { Dialogs } from "@/components/Dialogs";
import { MarkdownEditor } from "@/components/MarkdownEditor";
import { ShellAlerts } from "@/components/shell/ShellAlerts";
import { Sidebar } from "@/components/shell/Sidebar";
import { Toasts } from "@/components/Toasts";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { buildCommands } from "@/lib/commands";
import { useDialogs } from "@/lib/dialogs";
import {
  commitNow,
  fetchNow,
  primarySync,
  pullNow,
  pushNow,
  type SyncState,
  syncKind,
  syncWords,
  trackWords,
  useScmBusy,
} from "@/lib/gitsync";
import { applyChange, GH_KEYS, GIT_KEYS, queryClient } from "@/lib/queries";
import { ghAct, type Pull, prPrimary, prWords, usePulls, useScmNav } from "@/lib/scm";
import { LiveStream, setStream } from "@/lib/stream";
import { toast, useToasts } from "@/lib/toast";
import { useApp } from "@/store";
import { SyncBanner } from "@/views/scm/SyncPanel";
import { FIXTURES, SYNC } from "./fixtures";

class FakeApi extends ApiClient {
  calls: { method: string; path: string; body: unknown }[] = [];
  extra: [RegExp, unknown][] = [];
  pushErrors: ApiError[] = [];
  delay = 0;
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    this.calls.push({ method, path, body });
    const bare = path.split("?")[0];
    if (method !== "GET") {
      if (this.delay) await new Promise((r) => setTimeout(r, this.delay));
      if (bare.endsWith("/remote/push") && this.pushErrors.length) throw this.pushErrors.shift();
      const message = bare.endsWith("/remote/push") ? "Pushed 2 commits to origin/main." : bare.endsWith("/remote/pull") ? "Pulled 1 commit from origin/main." : "done";
      return { ok: true, message } as T;
    }
    for (const [re, value] of [...this.extra, ...FIXTURES]) if (re.test(bare)) return structuredClone(value) as T;
    throw new Error(`no fixture for ${path}`);
  }
}

let fake: FakeApi;

const settle = (ms = 40) =>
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
const toasts = () => useToasts.getState().toasts;
const sync = (over: Partial<SyncState>): SyncState => ({ ...(SYNC as unknown as SyncState), ...over });

const pull = (over: Partial<Pull> = {}): Pull => ({
  number: 7,
  title: "Dark mode",
  state: "open",
  draft: false,
  author: "me",
  head: "feature/dark",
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

function wrap(ui: React.ReactNode) {
  return (
    <QueryClientProvider client={queryClient}>
      {ui}
      <Dialogs />
      <Toasts />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  setStream(new LiveStream(fake));
  useApp.setState({ slug: "demo", view: "board" });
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

describe("sync words", () => {
  const cases: [string, Partial<SyncState>, string, string, string, string, string][] = [
    ["clean", { ahead: 0 }, "✓", "Up to date", "Up to date with origin/main (as of the last fetch, 5m ago).", "", ""],
    ["ahead", { ahead: 2 }, "↑", "2 to push", "2 commits on main aren't on origin/main yet.", "push", "Push 2 commits"],
    ["ahead", { ahead: 1 }, "↑", "1 to push", "1 commit on main aren't on origin/main yet.", "push", "Push 1 commit"],
    ["behind", { ahead: 0, behind: 3 }, "↓", "3 to pull", "origin/main has 3 new commits (as of the last fetch, 5m ago).", "pull", "Pull 3 commits"],
    ["behind", { ahead: 0, behind: 1, fetched: "" }, "↓", "1 to pull", "origin/main has 1 new commit (never fetched).", "pull", "Pull 1 commit"],
    ["diverged", { ahead: 2, behind: 3 }, "↕", "2 to push, 3 to pull", "main and origin/main have both changed. Pull first, then push.", "pull", "Pull 3 commits"],
    ["unpublished", { upstream: "", ahead: 2 }, "○", "Not published", "main isn't on origin yet. Publishing sends 2 commits.", "publish", "Publish branch"],
    ["unpublished", { upstream: "", ahead: 0 }, "○", "Not published", "main isn't on origin yet.", "publish", "Publish branch"],
    ["gone", { upstream_gone: true }, "○", "Upstream deleted", "origin/main was deleted on the remote. Publish to create it again.", "publish", "Publish branch"],
    ["no-remote", { remotes: [], remote: "", upstream: "" }, "!", "No remote", "This repository has no remote, so commits stay on this computer.", "add-remote", "Add a remote"],
    ["detached", { detached: true, branch: "" }, "!", "Detached HEAD", "You're not on a branch. Commits made here belong to no branch. Create a branch to keep them.", "branch", "Create branch here"],
    ["unborn", { no_commits: true, ahead: 0 }, "○", "No commits yet", "Make the first commit on main.", "", ""],
    ["none", { available: false }, "", "", "", "", ""],
  ];

  for (const [kind, over, symbol, word, detail, action, label] of cases) {
    it(`${kind}: ${word || "nothing"} (${detail.slice(0, 24)})`, () => {
      const s = sync(over);
      expect(syncKind(s)).toBe(kind);
      expect(syncWords(s, Date.now())).toEqual({ symbol, word, detail });
      expect(primarySync(s)).toEqual(action ? { action, label } : null);
    });
  }

  it("a state that is not a repo has no words", () => {
    expect(syncKind(sync({ is_repo: false }))).toBe("none");
  });

  it("an ahead state with push_blocked has no primary action and the detail ends with the text", () => {
    const text = "fix tracks origin/main, which has a different name. Push it from a terminal.";
    const s = sync({ ahead: 1, push_blocked: text });
    expect(primarySync(s)).toBeNull();
    expect(syncWords(s).detail.endsWith(text)).toBe(true);
  });

  it("trackWords for a branch row", () => {
    expect(trackWords("[ahead 1, behind 2]", "origin/main", false)).toBe("↑ 1 to push · ↓ 2 to pull");
    expect(trackWords("[ahead 1]", "origin/main", false)).toBe("↑ 1 to push");
    expect(trackWords("[gone]", "origin/x", false)).toBe("○ Upstream deleted");
    expect(trackWords("", "", false)).toBe("○ Not published");
    expect(trackWords("", "origin/main", false)).toBe("✓ Up to date");
    expect(trackWords("", "", true)).toBe("");
  });
});

describe("pull request words", () => {
  const words = (p: Pull) => prWords(p).map((w) => `${w.symbol} ${w.word}`);

  it("state words", () => {
    expect(words(pull())).toEqual(["● Open"]);
    expect(words(pull({ draft: true }))).toEqual(["◌ Draft"]);
    expect(words(pull({ state: "merged" }))).toEqual(["✓ Merged"]);
    expect(words(pull({ state: "closed" }))).toEqual(["✗ Closed"]);
  });

  it("review words", () => {
    expect(words(pull({ review_decision: "approved" }))).toEqual(["● Open", "✓ Approved"]);
    expect(words(pull({ review_decision: "changes_requested" }))).toEqual(["● Open", "✗ Changes requested"]);
    expect(words(pull({ review_decision: "review_required" }))).toEqual(["● Open", "• Review required"]);
  });

  it("check words", () => {
    expect(words(pull({ checks: { passed: 1, failed: 2, pending: 1, total: 4 } }))).toEqual(["● Open", "✗ 2 checks failing"]);
    expect(words(pull({ checks: { passed: 0, failed: 1, pending: 0, total: 1 } }))).toEqual(["● Open", "✗ 1 check failing"]);
    expect(words(pull({ checks: { passed: 1, failed: 0, pending: 1, total: 2 } }))).toEqual(["● Open", "○ Checks running"]);
    expect(words(pull({ checks: { passed: 2, failed: 0, pending: 0, total: 2 } }))).toEqual(["● Open", "✓ Checks passing"]);
  });

  it("primary action", () => {
    expect(prPrimary(pull({ state: "closed" }), "me")).toBe("reopen");
    expect(prPrimary(pull({ state: "merged" }), "me")).toBeNull();
    expect(prPrimary(pull({ draft: true }), "me")).toBe("ready");
    expect(prPrimary(pull({ draft: true, author: "rev" }), "me")).toBe("review");
    expect(prPrimary(pull({ author: "rev", review_decision: "review_required" }), "me")).toBe("review");
    expect(prPrimary(pull({ author: "me", review_decision: "review_required" }), "me")).toBe("merge");
    expect(prPrimary(pull({ author: "rev", review_decision: "approved" }), "me")).toBe("merge");
  });
});

describe("pushNow, pullNow and the busy store", () => {
  it("pushNow posts once and toasts the message", async () => {
    await act(async () => void (await pushNow("demo")));
    expect(posts()).toEqual(["/remote/push"]);
    expect(toasts().map((t) => [t.kind, t.title])).toEqual([["success", "Pushed 2 commits to origin/main."]]);
    expect(useScmBusy.getState().op).toBeNull();
  });

  it("two concurrent pushes make one POST", async () => {
    fake.delay = 30;
    let results: boolean[] = [];
    await act(async () => {
      results = await Promise.all([pushNow("demo"), pushNow("demo")]);
    });
    expect(results).toEqual([true, false]);
    expect(posts()).toEqual(["/remote/push"]);
  });

  it("a pull is ignored while a push runs, and the store shows which op", async () => {
    fake.delay = 30;
    let results: boolean[] = [];
    await act(async () => {
      const first = pushNow("demo");
      expect(useScmBusy.getState().op).toBe("push");
      results = [await pullNow("demo"), await first];
    });
    expect(results).toEqual([false, true]);
    expect(posts()).toEqual(["/remote/push"]);
  });

  it("a failed push shows Push failed with the text", async () => {
    fake.pushErrors = [new ApiError(409, "This repository has no remote.")];
    await act(async () => void (await pushNow("demo")));
    expect(toasts().map((t) => [t.kind, t.title, t.body])).toEqual([["error", "Push failed", "This repository has no remote."]]);
  });

  it("push and pull send the branch the screen showed, fetch sends none", async () => {
    queryClient.setQueryData(["git-sync", "demo", ""], sync({ branch: "feature/x" }));
    await act(async () => void (await pushNow("demo")));
    await act(async () => void (await pullNow("demo")));
    await act(async () => void (await fetchNow("demo")));
    const body = (suffix: string) => fake.calls.find((c) => c.path.endsWith(suffix))?.body;
    expect(body("/remote/push")).toEqual({ branch: "feature/x" });
    expect(body("/remote/pull")).toEqual({ branch: "feature/x" });
    expect(body("/remote/fetch")).toEqual({});
  });

  it("sends no branch for a detached HEAD or an unknown screen state", async () => {
    await act(async () => void (await pushNow("demo")));
    queryClient.setQueryData(["git-sync", "demo", ""], sync({ detached: true, branch: "" }));
    await act(async () => void (await pullNow("demo")));
    expect(fake.calls.filter((c) => c.method === "POST").map((c) => c.body)).toEqual([{}, {}]);
  });

  it("a switched branch error is shown as the failure", async () => {
    fake.pushErrors = [new ApiError(409, "You switched to feature. Refresh and try again.")];
    await act(async () => void (await pushNow("demo")));
    expect(toasts().map((t) => [t.title, t.body])).toEqual([["Push failed", "You switched to feature. Refresh and try again."]]);
  });

  it("invalidates the git keys and the pull detail", async () => {
    const spy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue(undefined);
    await act(async () => void (await pushNow("demo")));
    const keys = spy.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown[] }).queryKey));
    expect(keys).toContain(JSON.stringify(["git-sync", "demo"]));
    expect(keys).toContain(JSON.stringify(["git-refs", "demo"]));
    expect(keys).toContain(JSON.stringify(["gh-pull", "demo"]));
  });
});

describe("a rejected push", () => {
  const rejected = () => new ApiError(409, "Push rejected: origin/main has commits you don't have. Pull them first, then push again.\n\n ! [rejected] main -> main (fetch first)");

  it("asks, and Pull and push posts pull then push", async () => {
    fake.pushErrors = [rejected()];
    render(wrap(<div />));
    let done: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      done = pushNow("demo");
      await new Promise((r) => setTimeout(r, 20));
    });
    const modal = screen.getByRole("dialog");
    expect(within(modal).getByText("Pull first?")).toBeTruthy();
    expect(within(modal).getByText("Push rejected: origin/main has commits you don't have. Pull them first, then push again.")).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(modal).getByRole("button", { name: "Pull and push" }));
      expect(await done).toBe(true);
    });
    expect(posts()).toEqual(["/remote/push", "/remote/pull", "/remote/push"]);
  });

  it("cancelling posts nothing more", async () => {
    fake.pushErrors = [rejected()];
    render(wrap(<div />));
    let done: Promise<boolean> = Promise.resolve(true);
    await act(async () => {
      done = pushNow("demo");
      await new Promise((r) => setTimeout(r, 20));
    });
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
      expect(await done).toBe(false);
    });
    expect(posts()).toEqual(["/remote/push"]);
    expect(toasts()).toEqual([]);
  });

  it("a second rejection after the pull shows the error and does not loop", async () => {
    fake.pushErrors = [rejected(), rejected()];
    render(wrap(<div />));
    let done: Promise<boolean> = Promise.resolve(true);
    await act(async () => {
      done = pushNow("demo");
      await new Promise((r) => setTimeout(r, 20));
    });
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Pull and push" }));
      expect(await done).toBe(false);
    });
    expect(posts()).toEqual(["/remote/push", "/remote/pull", "/remote/push"]);
    expect(toasts().some((t) => t.kind === "error" && t.title === "Push failed")).toBe(true);
  });
});

describe("commitNow", () => {
  const input = { message: "Add dark mode", all: true, amend: false };

  it("without push shows the toast with a Push action that posts push", async () => {
    render(wrap(<div />));
    await act(async () => void (await commitNow("demo", input, false)));
    expect(posts()).toEqual(["/commit"]);
    expect(fake.calls.find((c) => c.path.endsWith("/commit"))?.body).toEqual(input);
    expect(screen.getByText("Committed on main. Not pushed yet.")).toBeTruthy();
    expect(screen.getByText("Push sends it to origin/main.")).toBeTruthy();
    await click(screen.getByRole("button", { name: "Push" }));
    expect(posts()).toEqual(["/commit", "/remote/push"]);
    expect(screen.queryByText("Committed on main. Not pushed yet.")).toBeNull();
  });

  it("with no remote says the commit stays here and offers no action", async () => {
    fake.extra = [[/\/git\/sync$/, sync({ remotes: [], remote: "", upstream: "", push_remote: "", push_ref: "" })]];
    render(wrap(<div />));
    await act(async () => void (await commitNow("demo", input, false)));
    expect(screen.getByText("Committed on main.")).toBeTruthy();
    expect(screen.getByText("This repository has no remote, so the commit stays on this computer.")).toBeTruthy();
    expect(toasts()[0].action).toBeUndefined();
  });

  it("with push_blocked shows the text as the body and offers no action", async () => {
    const text = "fix tracks origin/main, which has a different name. Push it from a terminal.";
    fake.extra = [[/\/git\/sync$/, sync({ ahead: 1, push_blocked: text })]];
    render(wrap(<div />));
    await act(async () => void (await commitNow("demo", input, false)));
    expect(screen.getByText("Committed on main. Not pushed yet.")).toBeTruthy();
    expect(screen.getByText(text)).toBeTruthy();
    expect(toasts()[0].action).toBeUndefined();
  });

  it("on a detached HEAD says to create a branch", async () => {
    fake.extra = [[/\/git\/sync$/, sync({ detached: true, branch: "" })]];
    await act(async () => void (await commitNow("demo", input, false)));
    expect(toasts()[0]).toMatchObject({ title: "Committed on a detached HEAD.", body: "Create a branch to keep this commit." });
  });

  it("with push posts commit and then push", async () => {
    await act(async () => void (await commitNow("demo", input, true)));
    expect(posts()).toEqual(["/commit", "/remote/push"]);
    expect(toasts().map((t) => t.title)).toEqual(["Pushed 2 commits to origin/main."]);
  });

  it("a failed push after the commit still returns true and says the commit landed", async () => {
    fake.pushErrors = [new ApiError(409, "This repository has no remote.")];
    let result = false;
    await act(async () => {
      result = await commitNow("demo", input, true);
    });
    expect(result).toBe(true);
    expect(posts()).toEqual(["/commit", "/remote/push"]);
    expect(toasts().map((t) => t.title)).toEqual(["Push failed", "Committed on main. Not pushed yet."]);
  });

  it("declining Pull first returns true and says the commit landed", async () => {
    fake.pushErrors = [new ApiError(409, "Push rejected: origin/main has commits you don't have. Pull them first, then push again.\n\nx")];
    render(wrap(<div />));
    let done: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      done = commitNow("demo", input, true);
      await new Promise((r) => setTimeout(r, 30));
    });
    let result = false;
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
      result = await done;
    });
    expect(result).toBe(true);
    expect(posts()).toEqual(["/commit", "/remote/push"]);
    expect(screen.getByText("Committed on main. Not pushed yet.")).toBeTruthy();
  });

  it("a rejected push after an amend never offers Pull and push", async () => {
    fake.pushErrors = [new ApiError(409, "Push rejected: origin/main has commits you don't have. Pull them first, then push again.\n\nx")];
    render(wrap(<div />));
    let result = false;
    await act(async () => {
      result = await commitNow("demo", { ...input, amend: true }, true);
    });
    expect(result).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(posts()).toEqual(["/commit", "/remote/push"]);
    expect(toasts().map((t) => t.title)).toEqual(["Push failed", "Amended the last commit on main. Not pushed yet."]);
  });

  it("a failed commit shows Commit failed and does not push", async () => {
    fake.request = async (method: string, path: string, body?: unknown) => {
      fake.calls.push({ method, path, body });
      throw new ApiError(409, "nothing to commit");
    };
    await act(async () => void (await commitNow("demo", input, true)));
    expect(posts()).toEqual(["/commit"]);
    expect(toasts().map((t) => [t.title, t.body])).toEqual([["Commit failed", "nothing to commit"]]);
  });
});

describe("toast actions", () => {
  it("a toast with an action renders its button, which runs and dismisses it", async () => {
    const run = vi.fn();
    render(wrap(<div />));
    await act(async () => void toast("info", "Hello", "Body", 0, { label: "Do it", run }));
    await click(screen.getByRole("button", { name: "Do it" }));
    expect(run).toHaveBeenCalledOnce();
    expect(screen.queryByText("Hello")).toBeNull();
  });

  it("an action toast stays until it is dismissed", () => {
    const spy = vi.spyOn(globalThis, "setTimeout");
    toast("info", "Hello", undefined, undefined, { label: "Go", run: () => {} });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("MarkdownEditor", () => {
  function Host({ onSubmit }: { onSubmit?: () => void }) {
    const [v, setV] = useState("");
    return <MarkdownEditor label="Description" value={v} onChange={setV} onSubmit={onSubmit} />;
  }

  it("Preview renders Markdown and says when there is nothing", async () => {
    render(<Host />);
    await click(screen.getByRole("button", { name: "Preview" }));
    expect(screen.getByText("Nothing to preview.")).toBeTruthy();
    await click(screen.getByRole("button", { name: "Write" }));
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Some **bold** text" } });
    await click(screen.getByRole("button", { name: "Preview" }));
    expect(screen.getByRole("button", { name: "Preview" }).getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".md-preview strong")?.textContent).toBe("bold");
    expect(screen.getByText("Markdown works.")).toBeTruthy();
  });

  it("Ctrl+Enter calls onSubmit", () => {
    const onSubmit = vi.fn();
    render(<Host onSubmit={onSubmit} />);
    const box = screen.getByLabelText("Description");
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledOnce();
  });
});

describe("ChipsInput", () => {
  function Host({ start = [] as string[] }) {
    const [v, setV] = useState(start);
    return (
      <ChipsInput label="Labels" values={v} onChange={setV} suggestions={["bug", "ui"]} validate={(x) => (x.includes(" ") ? "No spaces allowed." : null)} />
    );
  }
  const type = (text: string) => fireEvent.change(screen.getByLabelText("Labels"), { target: { value: text } });

  it("adds on Enter and on Add, trimmed and without duplicates", () => {
    render(<Host />);
    type("  bug ");
    fireEvent.keyDown(screen.getByLabelText("Labels"), { key: "Enter" });
    expect(screen.getByLabelText("Remove bug")).toBeTruthy();
    type("ui");
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByLabelText("Remove ui")).toBeTruthy();
    type("bug");
    fireEvent.keyDown(screen.getByLabelText("Labels"), { key: "Enter" });
    expect(screen.getAllByLabelText(/^Remove /)).toHaveLength(2);
    expect((screen.getByLabelText("Labels") as HTMLInputElement).value).toBe("");
  });

  it("adds on a comma", () => {
    render(<Host />);
    type("bug");
    fireEvent.keyDown(screen.getByLabelText("Labels"), { key: "," });
    expect(screen.getByLabelText("Remove bug")).toBeTruthy();
  });

  it("refuses a value the validator rejects and shows why", () => {
    render(<Host />);
    type("two words");
    fireEvent.keyDown(screen.getByLabelText("Labels"), { key: "Enter" });
    expect(screen.getByRole("alert").textContent).toBe("No spaces allowed.");
    expect(screen.queryAllByLabelText(/^Remove /)).toHaveLength(0);
    type("one");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("removes a chip", () => {
    render(<Host start={["bug", "ui"]} />);
    fireEvent.click(screen.getByLabelText("Remove bug"));
    expect(screen.queryByLabelText("Remove bug")).toBeNull();
    expect(screen.getByLabelText("Remove ui")).toBeTruthy();
  });
});

describe("SyncBanner", () => {
  const banner = (s: SyncState, always = false) => render(wrap(<SyncBanner slug="demo" s={s} always={always} />));

  it("shows the detail and the primary button, and lists commits after Show commits", async () => {
    banner(sync({}));
    expect(screen.getByText("2 commits on main aren't on origin/main yet.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Push 2 commits" })).toBeTruthy();
    expect(screen.queryByText("Add dark mode")).toBeNull();
    await click(screen.getByRole("button", { name: "Show commits" }));
    expect(screen.getByText("Will be pushed (2)")).toBeTruthy();
    expect(screen.getByText("Add dark mode")).toBeTruthy();
    expect(screen.getByText("Fix toggle")).toBeTruthy();
    await click(screen.getByRole("button", { name: "Hide commits" }));
    expect(screen.queryByText("Add dark mode")).toBeNull();
  });

  it("the primary button pushes", async () => {
    banner(sync({}));
    await click(screen.getByRole("button", { name: "Push 2 commits" }));
    expect(posts()).toEqual(["/remote/push"]);
  });

  it("renders nothing for a clean branch unless always is set", () => {
    const { container } = banner(sync({ ahead: 0 }));
    expect(container.querySelector(".sync-banner")).toBeNull();
    cleanup();
    banner(sync({ ahead: 0 }), true);
    expect(screen.getByText(/Up to date with origin\/main/)).toBeTruthy();
  });

  it("diverged offers Pull and Fetch and lists both sides", async () => {
    banner(sync({ ahead: 1, behind: 2, incoming: [SYNC.outgoing[1]] as never }));
    expect(screen.getByRole("button", { name: "Pull 2 commits" })).toBeTruthy();
    await click(screen.getByRole("button", { name: "Fetch" }));
    expect(posts()).toEqual(["/remote/fetch"]);
    await click(screen.getByRole("button", { name: "Show commits" }));
    expect(screen.getByText("Will be pulled (2)")).toBeTruthy();
    expect(screen.getByText("and 1 more")).toBeTruthy();
  });

  it("a blocked branch has no push button", () => {
    banner(sync({ ahead: 1, push_blocked: "fix tracks origin/main, which has a different name. Push it from a terminal." }));
    expect(screen.queryByRole("button", { name: /^Push/ })).toBeNull();
    expect(screen.getByText(/Push it from a terminal\.$/)).toBeTruthy();
  });

  it("disables the button and shows Pushing… while a push runs", async () => {
    fake.delay = 60;
    banner(sync({}));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Push 2 commits" }));
      await new Promise((r) => setTimeout(r, 10));
    });
    const b = screen.getByRole("button", { name: "Pushing…" }) as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    await settle(100);
    expect(screen.getByRole("button", { name: "Push 2 commits" })).toBeTruthy();
  });

  it("add a remote and create a branch call the hooks", async () => {
    const onAddRemote = vi.fn();
    const onCreateBranch = vi.fn();
    const { rerender } = render(wrap(<SyncBanner slug="demo" s={sync({ remotes: [], remote: "", upstream: "" })} onAddRemote={onAddRemote} onCreateBranch={onCreateBranch} />));
    await click(screen.getByRole("button", { name: "Add a remote" }));
    expect(onAddRemote).toHaveBeenCalledOnce();
    rerender(wrap(<SyncBanner slug="demo" s={sync({ detached: true, branch: "" })} onAddRemote={onAddRemote} onCreateBranch={onCreateBranch} />));
    await click(screen.getByRole("button", { name: "Create branch here" }));
    expect(onCreateBranch).toHaveBeenCalledOnce();
  });
});

describe("sync state in the shell", () => {
  it("shows the push state on the GitHub sidebar item and opens source control", async () => {
    render(wrap(<Sidebar />));
    await settle(80);
    await click(await screen.findByRole("button", { name: /GitHub.*2 to push/ }));
    expect(useApp.getState().view).toBe("git");
  });

  it("shows nothing when the branch is up to date", async () => {
    fake.extra = [[/\/git\/sync$/, sync({ ahead: 0 })]];
    render(wrap(<><Sidebar /><ShellAlerts /></>));
    await settle(80);
    expect(screen.queryByText(/to push|to pull|Not published|Upstream deleted|Behind|Diverged/)).toBeNull();
  });

  it("raises a PageHeader alert only when behind or diverged", async () => {
    fake.extra = [[/\/git\/sync$/, sync({ ahead: 2, behind: 0 })]];
    const { unmount } = render(wrap(<ShellAlerts />));
    await settle(80);
    expect(screen.queryByRole("button", { name: /Behind|Diverged/ })).toBeNull();
    unmount();
    cleanup();
    queryClient.clear();
    fake.extra = [[/\/git\/sync$/, sync({ ahead: 1, behind: 1 })]];
    render(wrap(<ShellAlerts />));
    await settle(80);
    const chip = await screen.findByRole("button", { name: /Diverged/ });
    expect(chip.className).toContain("is-warn");
    await click(chip);
    expect(useApp.getState().view).toBe("git");
  });
});

describe("palette commands", () => {
  const cmd = (id: string) => buildCommands().find((c) => c.id === id)!;

  it("has the four Source control commands", () => {
    const wanted = { "scm.push": "Push current branch", "scm.pull": "Pull current branch", "scm.fetch": "Fetch from remotes", "pr.current": "View pull request for this branch" };
    for (const [id, title] of Object.entries(wanted)) expect(cmd(id)).toMatchObject({ title, group: "Source control" });
  });

  it("need a workspace", () => {
    useApp.setState({ slug: null });
    const ids = buildCommands().map((c) => c.id);
    for (const id of ["scm.push", "scm.pull", "scm.fetch", "pr.current"]) expect(ids).not.toContain(id);
  });

  it("scm.push, scm.pull and scm.fetch post their routes", async () => {
    await act(async () => cmd("scm.push").run());
    await act(async () => cmd("scm.pull").run());
    await act(async () => cmd("scm.fetch").run());
    expect(posts()).toEqual(["/remote/push", "/remote/pull", "/remote/fetch"]);
  });

  it("pr.current opens the pull request for the branch", async () => {
    await act(async () => cmd("pr.current").run());
    const get = fake.calls.find((c) => c.path.includes("/github/pulls"))!;
    expect(get.path).toContain("state=open");
    expect(get.path).toContain("head=main");
    expect(useScmNav.getState().pr).toBe(7);
    expect(useApp.getState().view).toBe("github");
  });

  it("pr.current with no pull request offers Create pull request", async () => {
    fake.extra = [[/\/github\/pulls$/, { pulls: [], error: "" }]];
    render(wrap(<div />));
    await act(async () => cmd("pr.current").run());
    expect(screen.getByText("No open pull request for main")).toBeTruthy();
    await click(screen.getByRole("button", { name: "Create pull request" }));
    expect(useDialogs.getState().newPr).toEqual({ head: "main" });
  });

  it("pr.current shows a lookup error", async () => {
    fake.extra = [[/\/github\/pulls$/, { pulls: [], error: "GitHub's rate limit was reached." }]];
    await act(async () => cmd("pr.current").run());
    expect(toasts()[0]).toMatchObject({ kind: "error", body: "GitHub's rate limit was reached." });
  });

  it("pr.current on a detached HEAD does not call GitHub", async () => {
    fake.extra = [[/\/git\/sync$/, sync({ detached: true, branch: "" })]];
    await act(async () => cmd("pr.current").run());
    expect(fake.calls.some((c) => c.path.includes("/github/pulls"))).toBe(false);
    expect(toasts()[0].title).toBe("You're not on a branch");
  });
});

describe("query keys and hooks", () => {
  it("GIT_KEYS and GH_KEYS carry the new keys", () => {
    expect(GIT_KEYS).toContain("git-sync");
    expect(GH_KEYS).toContain("gh-pull-checks");
    expect(GH_KEYS).toContain("gh-repo-meta");
  });

  it("applyChange still refreshes the task keys", () => {
    const spy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue(undefined);
    applyChange("demo", ["tasks"]);
    const keys = spy.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown[] }).queryKey));
    expect(keys).toContain(JSON.stringify(["tasks", "demo"]));
    expect(keys).toContain(JSON.stringify(["workspaces"]));
    expect(keys.some((k) => k.includes("git-sync"))).toBe(false);
  });

  it("ghAct invalidates the git and GitHub keys", async () => {
    const spy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue(undefined);
    await ghAct("demo", "/pulls/7/comment", { body: "x" });
    const keys = spy.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown[] }).queryKey));
    expect(keys).toContain(JSON.stringify(["git-sync", "demo"]));
    expect(keys).toContain(JSON.stringify(["gh-pull", "demo"]));
    expect(keys).toContain(JSON.stringify(["gh-pull-checks", "demo"]));
  });

  it("usePulls adds head to the request and the key", async () => {
    const { result } = renderHook(() => usePulls("demo", "open", true, "feature/x"), { wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider> });
    await waitFor(() => expect(result.current.data).toBeTruthy());
    expect(fake.calls.find((c) => c.path.includes("/github/pulls"))?.path).toContain("head=feature%2Fx");
    expect(queryClient.getQueryData(["gh-pulls", "demo", "open", "feature/x"])).toBeTruthy();
  });

  it("usePulls with a head asks gh once, the plain list keeps polling", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
      const lookups = () => fake.calls.filter((c) => c.path.includes("/github/pulls")).length;
      const one = renderHook(() => usePulls("demo", "open", true, "feature/x"), { wrapper });
      await waitFor(() => expect(one.result.current.data).toBeTruthy());
      await act(async () => void (await vi.advanceTimersByTimeAsync(130_000)));
      expect(lookups()).toBe(1);
      one.unmount();
      const all = renderHook(() => usePulls("demo", "open", true), { wrapper });
      await waitFor(() => expect(all.result.current.data).toBeTruthy());
      await act(async () => void (await vi.advanceTimersByTimeAsync(130_000)));
      expect(lookups()).toBeGreaterThan(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("useScmNav.openPr selects the pull request and switches to the GitHub view", () => {
    useScmNav.getState().setTab("actions");
    useScmNav.getState().openPr(9);
    expect(useScmNav.getState().pr).toBe(9);
    expect(useScmNav.getState().tab).toBe("pulls");
    expect(useApp.getState().view).toBe("github");
    useScmNav.getState().clear();
    expect(useScmNav.getState().pr).toBeNull();
  });
});
