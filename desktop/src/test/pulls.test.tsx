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
import { GitHubView } from "@/views/GitHubView";
import { splitUnifiedDiff, unquoteGitPath } from "@/views/scm/FileDiffBrowser";
import { axeViolations } from "./a11y";
import { CHECKS, FIXTURES, SYNC } from "./fixtures";

class FakeApi extends ApiClient {
  calls: { method: string; path: string; body: unknown }[] = [];
  extra: [RegExp, unknown][] = [];
  failNext = new Map<RegExp, string>();
  getFail: [RegExp, string][] = [];
  getDelay: [RegExp, number][] = [];
  postReply: [RegExp, unknown][] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    this.calls.push({ method, path, body });
    const bare = path.split("?")[0];
    if (method !== "GET") {
      for (const [re, text] of this.failNext)
        if (re.test(bare)) {
          this.failNext.delete(re);
          throw new ApiError(409, text);
        }
      for (const [re, value] of this.postReply) if (re.test(bare)) return structuredClone(value) as T;
      return { ok: true, message: "done" } as T;
    }
    for (const [re, ms] of this.getDelay) if (re.test(bare)) await new Promise((r) => setTimeout(r, ms));
    for (const [re, text] of this.getFail) if (re.test(bare)) throw new ApiError(409, text);
    for (const [re, value] of [...this.extra, ...FIXTURES]) if (re.test(bare)) return structuredClone(value) as T;
    throw new Error(`no fixture for ${path}`);
  }
}

let fake: FakeApi;
let defaults: ReturnType<typeof queryClient.getDefaultOptions>;

const settle = (ms = 80) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

const click = async (el: HTMLElement) => {
  await act(async () => {
    fireEvent.click(el);
    await new Promise((r) => setTimeout(r, 30));
  });
};

const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

const addChip = async (label: string, value: string) => {
  const input = screen.getByLabelText(label);
  type(input, value);
  await act(async () => {
    fireEvent.keyDown(input, { key: "Enter" });
  });
};

const posts = () => fake.calls.filter((c) => c.method !== "GET");
const postsTo = (re: RegExp) => posts().filter((c) => re.test(c.path));
const gets = (re: RegExp) => fake.calls.filter((c) => c.method === "GET" && re.test(c.path));
const row = (re: RegExp) => FIXTURES.find(([r]) => r.source === re.source)![1] as Record<string, unknown>;
const DETAIL = row(/\/github\/pulls\/\d+$/);
const REFS = row(/\/git\/refs$/);
const detail = (over: Record<string, unknown> = {}) => [/\/github\/pulls\/\d+$/, { ...DETAIL, ...over }] as [RegExp, unknown];
const pull = (over: Partial<Pull> = {}): Pull => ({ ...(DETAIL as unknown as Pull), ...over });
const sync = (over: Partial<SyncState> = {}): SyncState => ({ ...(SYNC as unknown as SyncState), ...over });
const useSync = (over: Partial<SyncState>) => fake.extra.unshift([/\/git\/sync$/, sync(over)]);
const refsOn = (current: string) => [
  /\/git\/refs$/,
  {
    ...REFS,
    current,
    branches: [
      { name: "main", remote: false, current: current === "main", upstream: "origin/main", track: "", date: "", subject: "init" },
      { name: "feature/dark", remote: false, current: current === "feature/dark", upstream: "origin/feature/dark", track: "", date: "", subject: "dark" },
      { name: "origin/main", remote: true, current: false, upstream: "", track: "", date: "", subject: "init" },
    ],
  },
] as [RegExp, unknown];

async function openGithub() {
  render(
    <QueryClientProvider client={queryClient}>
      <GitHubView />
      <Dialogs />
      <Toasts />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(document.querySelector(".pr-actions, .pr-error")).toBeTruthy(), { timeout: 4000 });
  await settle(200);
}

async function openNew(req: { head?: string; base?: string }) {
  render(
    <QueryClientProvider client={queryClient}>
      <Dialogs />
      <Toasts />
    </QueryClientProvider>,
  );
  act(() => useDialogs.getState().openNewPr(req));
  await settle(400);
}

const primary = () => document.querySelector(".pr-actions .btn.primary")?.textContent?.trim();
const btn = (name: string | RegExp) => screen.getByRole("button", { name });
const dialog = () => within(screen.getByRole("dialog"));

beforeEach(() => {
  defaults = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({ queries: { ...defaults.queries, retry: false } });
  fake = new FakeApi();
  setApi(fake);
  setStream(new LiveStream(fake));
  Element.prototype.scrollIntoView = vi.fn();
  useApp.setState({ slug: "demo", view: "github" });
  useScmBusy.setState({ op: null });
  useToasts.setState({ toasts: [] });
  useDialogs.setState({ confirm: null, newPr: null });
  useScmNav.setState({ pr: null, tab: "pulls" });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
  vi.restoreAllMocks();
});

describe("pull request list", () => {
  it("shows a symbol and a word for state, review and checks", async () => {
    fake.extra.unshift([
      /\/github\/pulls$/,
      {
        pulls: [
          pull({ number: 1, title: "Open one", checks: { passed: 1, failed: 0, pending: 1, total: 2 } }),
          pull({ number: 2, title: "Draft one", draft: true }),
          pull({ number: 3, title: "Merged one", state: "merged" }),
          pull({ number: 4, title: "Closed one", state: "closed" }),
          pull({ number: 5, title: "Approved one", review_decision: "approved" }),
        ],
        error: "",
      },
    ]);
    await openGithub();
    for (const text of ["● Open", "◌ Draft", "✓ Merged", "✗ Closed", "✓ Approved", "○ Checks running"]) expect(screen.getAllByText(text).length).toBeGreaterThan(0);
  });

  it("shows the owner for a fork pull request", async () => {
    fake.extra.unshift([/\/github\/pulls$/, { pulls: [pull({ cross_repo: true, head_owner: "friend", head: "patch-1" })], error: "" }]);
    await openGithub();
    expect(screen.getAllByText(/friend:patch-1/).length).toBeGreaterThan(0);
  });

  it("shows an error with Try again that refetches", async () => {
    fake.extra.unshift([/\/github\/pulls$/, { pulls: [], error: "GitHub's rate limit was reached. Try again in a few minutes." }]);
    await openGithub();
    expect(screen.getByText(/rate limit was reached/)).toBeTruthy();
    const before = gets(/\/github\/pulls\?/).length;
    await click(btn("Try again"));
    expect(gets(/\/github\/pulls\?/).length).toBe(before + 1);
  });

  it("selects the pull request that Source control opened, even outside the list", async () => {
    useScmNav.setState({ pr: 12 });
    await openGithub();
    expect(gets(/\/github\/pulls\/12$/).length).toBeGreaterThan(0);
    expect(useScmNav.getState().pr).toBeNull();
  });
});

describe("pull request detail toolbar", () => {
  it("shows Review, Edit, Check out and Open on GitHub as buttons and Merge as the primary", async () => {
    fake.extra.unshift(detail({ author: "rev", review_decision: "approved" }));
    await openGithub();
    for (const name of ["Review…", "Edit", "Check out", "Open on GitHub"]) expect(btn(name)).toBeTruthy();
    expect(primary()).toBe("Merge…");
  });

  it("makes Ready for review the primary on your own draft and posts state/ready", async () => {
    fake.extra.unshift(detail({ draft: true, author: "me", review_decision: "" }));
    await openGithub();
    expect(primary()).toBe("Ready for review");
    expect((btn("Merge…") as HTMLButtonElement).disabled).toBe(true);
    expect(btn("Merge…").title).toBe("Mark it ready for review first");
    await click(btn("Ready for review"));
    expect(postsTo(/\/pulls\/7\/state\/ready$/).length).toBe(1);
  });

  it("makes Review the primary when someone else's pull request needs a review", async () => {
    fake.extra.unshift(detail({ author: "rev", review_decision: "review_required" }));
    await openGithub();
    expect(primary()).toBe("Review…");
  });

  it("disables Check out on the checked-out branch", async () => {
    fake.extra.unshift(refsOn("feature/dark"));
    await openGithub();
    const b = btn("Checked out") as HTMLButtonElement;
    expect(b.disabled).toBe(true);
  });

  it("converts to draft from the menu", async () => {
    await openGithub();
    await click(screen.getByTitle("More actions"));
    await click(screen.getByText("Convert to draft"));
    expect(postsTo(/\/pulls\/7\/state\/draft$/).length).toBe(1);
  });

  it("shows the plain error state with Try again and Open on GitHub", async () => {
    fake.getFail.push([/\/github\/pulls\/7$/, "GitHub's rate limit was reached. Try again in a few minutes."]);
    await openGithub();
    expect(screen.getByText("Couldn't load pull request #7")).toBeTruthy();
    expect(screen.getByText(/rate limit was reached/)).toBeTruthy();
    expect(btn("Open on GitHub")).toBeTruthy();
    const before = gets(/\/github\/pulls\/7$/).length;
    await click(btn("Try again"));
    expect(gets(/\/github\/pulls\/7$/).length).toBe(before + 1);
  });
});

describe("branch banner", () => {
  it("offers Push when the checked-out branch is ahead of the pull request", async () => {
    fake.extra.unshift(refsOn("feature/dark"));
    useSync({ branch: "feature/dark", upstream: "origin/feature/dark", ahead: 2 });
    await openGithub();
    expect(screen.getByText("2 local commits on feature/dark aren't in this pull request yet.")).toBeTruthy();
    await click(btn("Push 2 commits"));
    expect(postsTo(/\/git\/remote\/push$/).length).toBe(1);
  });

  it("offers Check out to push when the branch is not checked out", async () => {
    fake.extra.unshift(refsOn("main"));
    useSync({ branch: "feature/dark", upstream: "origin/feature/dark", ahead: 1 });
    await openGithub();
    expect(screen.getByText("1 local commit on feature/dark isn't in this pull request yet.")).toBeTruthy();
    expect(btn("Check out to push")).toBeTruthy();
  });

  it("shows the blocked text instead of a Push button", async () => {
    fake.extra.unshift(refsOn("feature/dark"));
    useSync({ branch: "feature/dark", upstream: "origin/feature/dark", ahead: 1, push_blocked: "feature/dark tracks origin/main, which has a different name. Push it from a terminal." });
    await openGithub();
    expect(screen.getByText(/Push it from a terminal\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Push/ })).toBeNull();
  });

  it("stays hidden when the local branch does not track the pull request branch", async () => {
    useSync({ branch: "feature/dark", upstream: "origin/feature/dark", ahead: 2 });
    await openGithub();
    expect(screen.queryByText(/aren't in this pull request yet/)).toBeNull();
  });
});

describe("review dialog", () => {
  it("posts comment, request changes and approve with the right events", async () => {
    fake.extra.unshift(detail({ author: "rev", review_decision: "" }));
    await openGithub();
    await click(btn("Review…"));
    expect(dialog().getByText("Review #7")).toBeTruthy();
    expect((btn("Submit review") as HTMLButtonElement).disabled).toBe(true);
    type(screen.getByLabelText("Summary"), "Looks fine");
    await click(btn("Submit review"));
    expect(postsTo(/\/pulls\/7\/review$/).at(-1)?.body).toEqual({ event: "comment", body: "Looks fine" });
    expect(screen.queryByRole("dialog")).toBeNull();

    await click(btn("Review…"));
    await click(screen.getByRole("radio", { name: /Request changes/ }));
    expect((btn("Submit review") as HTMLButtonElement).disabled).toBe(true);
    type(screen.getByLabelText("Summary"), "Please fix the test");
    await click(btn("Submit review"));
    expect(postsTo(/\/pulls\/7\/review$/).at(-1)?.body).toEqual({ event: "request_changes", body: "Please fix the test" });

    await click(btn("Review…"));
    await click(screen.getByRole("radio", { name: /Approve/ }));
    await click(btn("Submit review"));
    expect(postsTo(/\/pulls\/7\/review$/).at(-1)?.body).toEqual({ event: "approve", body: "" });
  });

  it("previews the summary as Markdown", async () => {
    await openGithub();
    await click(btn("Review…"));
    type(screen.getByLabelText("Summary"), "This is **bold**");
    await click(dialog().getByRole("button", { name: "Preview" }));
    expect(dialog().getByText("bold").tagName).toBe("STRONG");
  });

  it("disables Approve and Request changes on your own pull request", async () => {
    await openGithub();
    await click(btn("Review…"));
    expect((screen.getByRole("radio", { name: /Approve/ }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("radio", { name: /Request changes/ }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("radio", { name: /Comment/ }) as HTMLInputElement).disabled).toBe(false);
    expect(dialog().getByText("GitHub doesn't let you approve or request changes on your own pull request.")).toBeTruthy();
  });

  it("stays open with the error text when the review fails", async () => {
    fake.extra.unshift(detail({ author: "rev", review_decision: "" }));
    fake.failNext.set(/\/pulls\/7\/review$/, "Couldn't reach GitHub. Check your internet connection and try again.");
    await openGithub();
    await click(btn("Review…"));
    type(screen.getByLabelText("Summary"), "Hello");
    await click(btn("Submit review"));
    expect(dialog().getByRole("alert").textContent).toContain("Couldn't reach GitHub");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("conversation comment box", () => {
  it("previews Markdown and posts the comment", async () => {
    await openGithub();
    const box = screen.getByLabelText("Comment");
    type(box, "Nice **work**");
    await click(screen.getByRole("button", { name: "Preview" }));
    expect(screen.getByText("work").tagName).toBe("STRONG");
    await click(screen.getByRole("button", { name: "Write" }));
    await click(screen.getByRole("button", { name: "Comment" }));
    expect(postsTo(/\/pulls\/7\/comment$/).at(-1)?.body).toEqual({ body: "Nice **work**" });
    expect((screen.getByLabelText("Comment") as HTMLTextAreaElement).value).toBe("");
  });

  it("posts with Ctrl+Enter", async () => {
    await openGithub();
    const box = screen.getByLabelText("Comment");
    type(box, "Quick note");
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    });
    expect(postsTo(/\/pulls\/7\/comment$/).length).toBe(1);
  });
});

describe("edit dialog", () => {
  it("sends only the changed fields and the add and remove lists", async () => {
    fake.extra.unshift(detail({ review_requests: ["old"], labels: ["ui"] }));
    await openGithub();
    await click(btn("Edit"));
    expect((btn("Save") as HTMLButtonElement).disabled).toBe(true);
    type(screen.getByLabelText("Title"), "Dark mode v2");
    await addChip("Reviewers", "rev");
    await click(screen.getByRole("button", { name: "Remove old" }));
    await addChip("Labels", "bug");
    await click(btn("Save"));
    const patch = fake.calls.find((c) => c.method === "PATCH");
    expect(patch?.path).toMatch(/\/github\/pulls\/7$/);
    expect(patch?.body).toEqual({ title: "Dark mode v2", add_reviewers: ["rev"], remove_reviewers: ["old"], add_labels: ["bug"] });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("removes a label and changes the base", async () => {
    await openGithub();
    await click(btn("Edit"));
    await click(screen.getByRole("button", { name: "Remove ui" }));
    fireEvent.change(screen.getByLabelText("Base branch"), { target: { value: "feature/dark" } });
    await click(btn("Save"));
    expect(fake.calls.find((c) => c.method === "PATCH")?.body).toEqual({ base: "feature/dark", remove_labels: ["ui"] });
  });

  it("refuses a bad reviewer name", async () => {
    await openGithub();
    await click(btn("Edit"));
    await addChip("Reviewers", "bad user!");
    expect(dialog().getByRole("alert").textContent).toContain("Not a GitHub user or team");
  });

  it("stays open with the error when the save fails", async () => {
    fake.failNext.set(/\/github\/pulls\/7$/, "GraphQL: Could not resolve to a User with the login of 'ghost'.");
    await openGithub();
    await click(btn("Edit"));
    type(screen.getByLabelText("Title"), "Other title");
    await click(btn("Save"));
    expect(dialog().getByRole("alert").textContent).toContain("Could not resolve to a User");
  });
});

describe("merge dialog", () => {
  it("offers only the allowed methods, warns, and pins the head commit", async () => {
    fake.extra.unshift(detail({ review_decision: "changes_requested", checks: { passed: 0, failed: 1, pending: 0, total: 1 }, merge_state: "blocked" }));
    await openGithub();
    await click(btn("Merge…"));
    expect(dialog().getByRole("radio", { name: /Squash and merge/ })).toBeTruthy();
    expect(dialog().getByRole("radio", { name: /Rebase and merge/ })).toBeTruthy();
    expect(dialog().queryByRole("radio", { name: /Create a merge commit/ })).toBeNull();
    expect((dialog().getByRole("radio", { name: /Rebase and merge/ }) as HTMLInputElement).checked).toBe(true);
    expect(dialog().getByText("✗ 1 check failing")).toBeTruthy();
    expect(dialog().getByText("✗ Changes were requested")).toBeTruthy();
    expect(dialog().getByText(/GitHub says merging is blocked/)).toBeTruthy();
    await click(btn("Rebase and merge"));
    expect(postsTo(/\/pulls\/7\/merge$/).at(-1)?.body).toEqual({ method: "rebase", delete_branch: true, match_head: "b".repeat(40) });
  });

  it("warns about running checks and a required review", async () => {
    fake.extra.unshift(detail({ review_decision: "review_required" }));
    await openGithub();
    await click(btn("Merge…"));
    expect(dialog().getByText("○ Checks are still running")).toBeTruthy();
    expect(dialog().getByText("• A review is required")).toBeTruthy();
  });

  it("shows the local branch hint while Delete is ticked", async () => {
    await openGithub();
    await click(btn("Merge…"));
    const hint = /This also deletes your local feature\/dark branch/;
    expect(dialog().getByText(hint)).toBeTruthy();
    await click(dialog().getByRole("checkbox"));
    expect(dialog().queryByText(hint)).toBeNull();
    await click(dialog().getByRole("checkbox"));
    expect(dialog().getByText(hint)).toBeTruthy();
  });

  it("keeps the dialog open on a 409 and lets the user untick Delete and try again", async () => {
    const text = "Your local feature/dark has 1 commit that aren't on GitHub. Push them or untick Delete branch.";
    fake.failNext.set(/\/pulls\/7\/merge$/, text);
    await openGithub();
    await click(btn("Merge…"));
    await click(btn("Rebase and merge"));
    expect(dialog().getByRole("alert").textContent).toContain(text);
    expect(useToasts.getState().toasts.some((t) => t.body === text)).toBe(true);
    expect(screen.getByRole("dialog")).toBeTruthy();
    await click(dialog().getByRole("checkbox"));
    await click(btn("Rebase and merge"));
    const merges = postsTo(/\/pulls\/7\/merge$/);
    expect(merges.length).toBe(2);
    expect(merges[1].body).toMatchObject({ delete_branch: false });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("disables Merge on conflicts", async () => {
    fake.extra.unshift(detail({ mergeable: "conflicting" }));
    await openGithub();
    const b = btn("Merge…") as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    expect(b.title).toBe("This branch has conflicts with main. Resolve them first.");
  });
});

describe("checks and files tabs", () => {
  it("lists checks with a symbol and a word", async () => {
    await openGithub();
    await click(screen.getByRole("tab", { name: /^Checks/ }));
    expect(screen.getByText("✓ Passed")).toBeTruthy();
    expect(screen.getByText("○ Running")).toBeTruthy();
    expect(screen.getByText("build")).toBeTruthy();
    expect(screen.getAllByText("CI").length).toBe(2);
    expect(screen.getAllByRole("button", { name: /^Details for / }).map((b) => b.getAttribute("aria-label"))).toEqual(["Details for build"]);
  });

  it("shows failed, skipped and cancelled checks and the empty state", async () => {
    fake.extra.unshift([
      /\/github\/pulls\/\d+\/checks$/,
      {
        checks: [
          { ...CHECKS[0], name: "lint", bucket: "fail" },
          { ...CHECKS[0], name: "docs", bucket: "skipping" },
          { ...CHECKS[0], name: "e2e", bucket: "cancel" },
        ],
        error: "",
      },
    ]);
    await openGithub();
    await click(screen.getByRole("tab", { name: /^Checks/ }));
    expect(screen.getByText("✗ Failed")).toBeTruthy();
    expect(screen.getByText("- Skipped")).toBeTruthy();
    expect(screen.getByText("✗ Cancelled")).toBeTruthy();
  });

  it("says when there are no checks", async () => {
    fake.extra.unshift([/\/github\/pulls\/\d+\/checks$/, { checks: [], error: "" }]);
    await openGithub();
    await click(screen.getByRole("tab", { name: /^Checks/ }));
    expect(screen.getByText("No checks on this pull request.")).toBeTruthy();
  });

  it("shows a checks error with Try again", async () => {
    fake.extra.unshift([/\/github\/pulls\/\d+\/checks$/, { checks: [], error: "Couldn't reach GitHub. Check your internet connection and try again." }]);
    await openGithub();
    await click(screen.getByRole("tab", { name: /^Checks/ }));
    expect(screen.getByText(/Couldn't reach GitHub/)).toBeTruthy();
    const before = gets(/\/checks$/).length;
    await click(btn("Try again"));
    expect(gets(/\/checks$/).length).toBe(before + 1);
  });

  it("marks a file that was not sent and hints how many were shown", async () => {
    const diff = "diff --git a/src/app.py b/src/app.py\n--- a/src/app.py\n+++ b/src/app.py\n@@ -1,2 +1,2 @@\n context\n-old\n+new";
    fake.extra.unshift([
      /\/github\/pulls\/\d+\/diff$/,
      {
        diff,
        files: [
          { path: "src/app.py", added: 1, removed: 1, binary: false, shown: true },
          { path: "big.py", added: 400, removed: 0, binary: false, shown: false },
        ],
        total: 2,
      },
    ]);
    await openGithub();
    await click(screen.getByRole("tab", { name: /^Files/ }));
    expect(screen.getByText("Showing 1 of 2 files.")).toBeTruthy();
    await click(screen.getByTitle("big.py"));
    await settle(60);
    expect(screen.getByText(/Not shown here because the pull request is large/)).toBeTruthy();
  });

  it("shows a diff error inline with Open on GitHub", async () => {
    fake.getFail.push([/\/github\/pulls\/7\/diff$/, "HTTP 406: Sorry, the diff exceeded the maximum number of files (300)."]);
    await openGithub();
    await click(screen.getByRole("tab", { name: /^Files/ }));
    expect(screen.getByText(/diff exceeded the maximum number of files/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Open on GitHub" }).length).toBeGreaterThan(0);
  });
});

describe("splitUnifiedDiff with quoted paths", () => {
  const quoted = 'diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"\n--- "a/caf\\303\\251.txt"\n+++ "b/caf\\303\\251.txt"\n@@ -1 +1 @@\n-a\n+b';
  const plain = "diff --git a/my file.txt b/my file.txt\n--- a/my file.txt\n+++ b/my file.txt\n@@ -1 +1 @@\n-c\n+d";

  it("keeps a quoted non-ascii path as its own file, first or later", () => {
    const first = splitUnifiedDiff(`${quoted}\n${plain}`);
    expect([...first.keys()]).toEqual(["café.txt", "my file.txt"]);
    expect(first.get("café.txt")).toBe(quoted);
    const later = splitUnifiedDiff(`${plain}\n${quoted}`);
    expect([...later.keys()]).toEqual(["my file.txt", "café.txt"]);
    expect(later.get("my file.txt")).toBe(plain);
  });

  it("unquotes C-style escapes and octal UTF-8 bytes", () => {
    expect(unquoteGitPath("caf\\303\\251")).toBe("café");
    expect(unquoteGitPath('a\\tb\\\\c\\"d')).toBe('a\tb\\c"d');
    expect(unquoteGitPath("\\346\\227\\245\\346\\234\\254")).toBe("日本");
    expect(unquoteGitPath("plain é")).toBe("plain é");
  });
});

describe("new pull request dialog", () => {
  const OUT = {
    ok: true,
    message: "Opened pull request #8. Pushed 2 commits first.",
    url: "https://github.com/me/app/pull/8",
    number: 8,
    pushed: 2,
  };

  it("lists the commits to push and posts push, reviewers and labels", async () => {
    useSync({ branch: "feature/x", upstream: "origin/feature/x", ahead: 2 });
    fake.postReply.push([/\/github\/pulls$/, OUT]);
    await openNew({ head: "feature/x" });
    expect(screen.getByText("Push first")).toBeTruthy();
    expect(screen.getByText("Add dark mode")).toBeTruthy();
    expect(screen.getByText("Fix toggle")).toBeTruthy();
    expect(btn("Push and open pull request")).toBeTruthy();
    await addChip("Reviewers", "rev");
    await addChip("Labels", "bug");
    await click(btn("Push and open pull request"));
    const post = postsTo(/\/github\/pulls$/)[0];
    expect(post.body).toEqual({ title: "Feature work", body: "", base: "main", head: "feature/x", draft: false, push: true, reviewers: ["rev"], labels: ["bug"] });
  });

  it("opens the new pull request in the GitHub view with an Open on GitHub toast", async () => {
    useApp.setState({ view: "git" });
    useSync({ branch: "feature/x", upstream: "origin/feature/x", ahead: 2 });
    fake.postReply.push([/\/github\/pulls$/, OUT]);
    await openNew({ head: "feature/x" });
    await click(btn("Push and open pull request"));
    expect(useScmNav.getState().pr).toBe(8);
    expect(useApp.getState().view).toBe("github");
    expect(useDialogs.getState().newPr).toBeNull();
    const t = useToasts.getState().toasts.at(-1);
    expect(t?.title).toBe(OUT.message);
    expect(t?.action?.label).toBe("Open on GitHub");
  });

  it("keeps the dialog open and shows the error when creating fails", async () => {
    useSync({ branch: "feature/x", upstream: "origin/feature/x", ahead: 0, behind: 0 });
    fake.failNext.set(/\/github\/pulls$/, "Couldn't reach GitHub. Check your internet connection and try again.");
    await openNew({ head: "feature/x" });
    expect(btn("Open pull request")).toBeTruthy();
    await click(btn("Open pull request"));
    expect(useToasts.getState().toasts.at(-1)?.body).toContain("Couldn't reach GitHub");
    expect(useDialogs.getState().newPr).not.toBeNull();
    expect(postsTo(/\/github\/pulls$/)[0].body).toMatchObject({ push: false });
  });

  it("forces Push first for an unpublished head", async () => {
    useSync({ branch: "feature/x", upstream: "", ahead: 2 });
    await openNew({ head: "feature/x" });
    const box = screen.getByRole("checkbox", { name: /Push these commits before opening/ }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(true);
    expect(screen.getByText("The branch must be on GitHub before a pull request can use it.")).toBeTruthy();
  });

  it("lets the user skip Push first for a tracked head that is ahead", async () => {
    useSync({ branch: "feature/x", upstream: "origin/feature/x", ahead: 1 });
    await openNew({ head: "feature/x" });
    await click(screen.getByRole("checkbox", { name: /Push these commits before opening/ }));
    expect(btn("Open pull request")).toBeTruthy();
    await click(btn("Open pull request"));
    expect(postsTo(/\/github\/pulls$/)[0].body).toMatchObject({ push: false });
  });

  it("keeps Create disabled until the sync state has loaded", async () => {
    useSync({ branch: "feature/x", upstream: "origin/feature/x", ahead: 0, behind: 0 });
    fake.getDelay.push([/\/git\/sync$/, 900]);
    await openNew({ head: "feature/x" });
    expect(dialog().getByDisplayValue("Feature work")).toBeTruthy();
    expect((btn("Open pull request") as HTMLButtonElement).disabled).toBe(true);
    await settle(1200);
    expect((btn("Open pull request") as HTMLButtonElement).disabled).toBe(false);
  });

  it("looks the head up once and does not poll gh while the dialog is open", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      useSync({ branch: "feature/x", upstream: "origin/feature/x", ahead: 0, behind: 0 });
      await openNew({ head: "feature/x" });
      const lookups = () => gets(/\/github\/pulls\?/).filter((c) => c.path.includes("head=")).length;
      expect(lookups()).toBe(1);
      await act(async () => void (await vi.advanceTimersByTimeAsync(130_000)));
      expect(lookups()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("disables Create for a diverged head", async () => {
    useSync({ branch: "feature/x", upstream: "origin/feature/x", ahead: 1, behind: 1 });
    await openNew({ head: "feature/x" });
    expect(screen.getByText(/have both changed/)).toBeTruthy();
    expect((btn("Open pull request") as HTMLButtonElement).disabled).toBe(true);
  });

  it("disables Create for a blocked head while Push first is on", async () => {
    const text = "feature/x tracks origin/main, which has a different name. Push it from a terminal.";
    useSync({ branch: "feature/x", upstream: "origin/main", ahead: 1, push_blocked: text });
    await openNew({ head: "feature/x" });
    expect(screen.getByText(`✗ ${text}`)).toBeTruthy();
    expect((btn("Push and open pull request") as HTMLButtonElement).disabled).toBe(true);
    await click(screen.getByRole("checkbox", { name: /Push these commits before opening/ }));
    expect((btn("Open pull request") as HTMLButtonElement).disabled).toBe(false);
  });

  it("disables Create when there is no remote", async () => {
    useSync({ branch: "feature/x", upstream: "", remotes: [], remote: "", ahead: 1 });
    await openNew({ head: "feature/x" });
    expect(screen.getByText("✗ Add a remote first.")).toBeTruthy();
    expect((btn("Open pull request") as HTMLButtonElement).disabled).toBe(true);
  });

  it("refuses a head equal to the base and offers Create branch", async () => {
    await openNew({ head: "main" });
    expect(screen.getByText("Create a branch for these commits first, then open the pull request from it.")).toBeTruthy();
    expect((btn(/open pull request/i) as HTMLButtonElement).disabled).toBe(true);
    await click(btn("Create branch"));
    type(screen.getByPlaceholderText("feature/settings-page"), "feature/new-thing");
    await click(btn("Create and switch"));
    const post = postsTo(/\/git\/branch$/)[0];
    expect(post.body).toEqual({ name: "feature/new-thing", switch: true });
    expect(postsTo(/\/github\/pulls$/).length).toBe(0);
  });

  it("shows View pull request instead of the form when one is already open", async () => {
    await openNew({ head: "feature/dark" });
    expect(screen.getByText("A pull request for feature/dark is already open: #7 Dark mode")).toBeTruthy();
    expect((btn(/open pull request/i) as HTMLButtonElement).disabled).toBe(true);
    useApp.setState({ view: "git" });
    await click(btn("View pull request"));
    expect(useScmNav.getState().pr).toBe(7);
    expect(useApp.getState().view).toBe("github");
    expect(useDialogs.getState().newPr).toBeNull();
  });

  it("offers to push the commits that update an open pull request", async () => {
    fake.extra.unshift(refsOn("feature/dark"));
    useSync({ branch: "feature/dark", upstream: "origin/feature/dark", ahead: 2 });
    await openNew({ head: "feature/dark" });
    await click(btn("Push 2 commits to update it"));
    expect(postsTo(/\/git\/remote\/push$/).length).toBe(1);
  });

  it("disables Create when the workspace has no GitHub repository", async () => {
    fake.extra.unshift([/\/github\/repo$/, { repo: null, error: "" }]);
    useSync({ branch: "feature/x", upstream: "origin/feature/x", ahead: 0 });
    await openNew({ head: "feature/x" });
    expect(screen.getByText("This workspace isn't connected to a GitHub repository.")).toBeTruthy();
    expect(btn("Ask Claude to create it")).toBeTruthy();
    expect((btn("Open pull request") as HTMLButtonElement).disabled).toBe(true);
  });

  it("previews the commits and files of the compare", async () => {
    useSync({ branch: "feature/x", upstream: "origin/feature/x", ahead: 0 });
    await openNew({ head: "feature/x" });
    await click(btn("Commits (1)"));
    expect(screen.getAllByText("Feature work").length).toBeGreaterThan(0);
    await click(btn("Files (1)"));
    expect(screen.getByText("src/app.py")).toBeTruthy();
  });

  it("compares against the remote base branch when it exists", async () => {
    useSync({ branch: "feature/x", upstream: "origin/feature/x", ahead: 0 });
    await openNew({ head: "feature/x" });
    expect(gets(/\/git\/compare\?/).some((c) => c.path.includes("base=origin%2Fmain"))).toBe(true);
  });

});

describe("accessibility", () => {
  it("github has no axe violations on any tab", async () => {
    await openGithub();
    expect(await axeViolations(document.body)).toEqual([]);
    for (const name of [/^Commits/, /^Files/, /^Checks/]) {
      await click(screen.getByRole("tab", { name }));
      await settle();
      expect(await axeViolations(document.body), String(name)).toEqual([]);
    }
    await click(screen.getByRole("tab", { name: "Actions" }));
    await settle(150);
    expect(await axeViolations(document.body)).toEqual([]);
  }, 30_000);

  it("pull status shows words", async () => {
    fake.extra.unshift([/\/github\/pulls$/, { pulls: [pull({ number: 3, title: "Merged one", state: "merged" }), pull({ number: 4, title: "Draft one", draft: true })], error: "" }]);
    await openGithub();
    const list = screen.getByRole("list", { name: "Pull requests" });
    const rows = within(list).getAllByRole("button");
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining("✓ Merged"), expect.stringContaining("◌ Draft")]);
    expect(rows[0].getAttribute("aria-current")).toBe("true");
    await click(rows[1]);
    expect(rows[1].getAttribute("aria-current")).toBe("true");
    expect(rows[0].hasAttribute("aria-pressed")).toBe(false);
  });

  it("the pull request tab label caps a long title at 200 characters", async () => {
    fake.extra.unshift(detail({ title: "x".repeat(500) }));
    await openGithub();
    const name = screen.getByRole("tablist", { name: /^Pull request #7/ }).getAttribute("aria-label")!;
    expect(name.length).toBe("Pull request #7: ".length + 200);
    expect(name.endsWith("x…")).toBe(true);
  });

  it("the state filter and the text filter have names", async () => {
    await openGithub();
    expect(screen.getByRole("combobox", { name: "Show pull requests" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Filter pull requests" })).toBeTruthy();
  });

  it("GitHub tabs and pull request tabs are tablists", async () => {
    await openGithub();
    expect(screen.queryByRole("tablist", { name: "GitHub" })).toBeNull();
    const page = within(screen.getByRole("tablist", { name: "GitHub sections" }));
    expect(page.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Source control", "Pull requests", "Actions"]);
    expect(page.getByRole("tab", { name: "Pull requests" }).getAttribute("aria-selected")).toBe("true");
    await click(page.getByRole("tab", { name: "Actions" }));
    expect(useScmNav.getState().tab).toBe("actions");
    expect(page.getByRole("tab", { name: "Actions" }).getAttribute("aria-selected")).toBe("true");
    await click(page.getByRole("tab", { name: "Pull requests" }));
    const detail = screen.getByRole("tablist", { name: /^Pull request #7/ });
    const tabs = within(detail).getAllByRole("tab");
    tabs[0].focus();
    await act(async () => {
      fireEvent.keyDown(tabs[0], { key: "ArrowRight" });
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(document.activeElement?.textContent).toMatch(/^Commits/);
    expect(document.activeElement?.getAttribute("aria-selected")).toBe("true");
  });

  it("runs table has headers and status words", async () => {
    await openGithub();
    await click(screen.getByRole("tab", { name: "Actions" }));
    await settle(150);
    const region = screen.getByRole("region", { name: "Workflow runs" });
    expect(region.tabIndex).toBe(0);
    expect(region.hasAttribute("data-scroll-2d")).toBe(true);
    const table = within(region).getByRole("table", { name: "Workflow runs" });
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Status", "Run", "Workflow", "Branch", "Event", "Started"]);
    expect(within(table).getByText("push")).toBeTruthy();
    expect(within(table).getByText("Failed")).toBeTruthy();
    expect(within(table).getByText("✕").getAttribute("aria-hidden")).toBe("true");
    const open = within(table).getByRole("button", { name: "Fix login" });
    await click(open);
    expect(open.getAttribute("aria-current")).toBe("true");
    expect(open.hasAttribute("aria-pressed")).toBe(false);
    expect(screen.getByRole("button", { name: "Re-run failed jobs" })).toBeTruthy();
  });

  it("runs show an alert with Try again when they fail to load", async () => {
    fake.getFail.push([/\/github\/runs$/, "gh exploded"]);
    await openGithub();
    await click(screen.getByRole("tab", { name: "Actions" }));
    const alert = await waitFor(() => screen.getByRole("heading", { name: "Couldn't load the workflow runs" }).closest('[role="alert"]') as HTMLElement, { timeout: 4000 });
    expect(alert.textContent).toContain("gh exploded");
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    fake.getFail = [];
    await click(within(alert).getByRole("button", { name: "Try again" }));
    await settle(150);
    expect(screen.getByRole("table", { name: "Workflow runs" })).toBeTruthy();
  });

  it("the account shows an alert with Try again when it fails to load", async () => {
    fake.getFail.push([/\/github\/account$/, "gh missing"]);
    render(
      <QueryClientProvider client={queryClient}>
        <GitHubView />
      </QueryClientProvider>,
    );
    const alert = await waitFor(() => screen.getByRole("heading", { name: "Couldn't read your GitHub account" }).closest('[role="alert"]') as HTMLElement, { timeout: 4000 });
    expect(alert.textContent).toContain("gh missing");
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("no workflow runs shows the empty state", async () => {
    fake.extra.unshift([/\/github\/runs$/, { available: true, runs: [], error: "" }]);
    await openGithub();
    await click(screen.getByRole("tab", { name: "Actions" }));
    await settle(150);
    expect(screen.getByRole("heading", { level: 2, name: "No workflow runs" })).toBeTruthy();
  });

  it("chip remove buttons are named", async () => {
    useSync({ branch: "feature/x", upstream: "origin/feature/x", ahead: 0 });
    await openNew({ head: "feature/x" });
    await addChip("Reviewers", "rev");
    const remove = screen.getByRole("button", { name: "Remove rev" });
    expect(remove.className).toBe("chip-x");
  });

  it("the new pull request dialog keeps its static styles in CSS", async () => {
    await openNew({ head: "feature/dark" });
    const styled = [...document.querySelectorAll("[style]")].map((e) => e.getAttribute("style")!.trim()).filter((s) => !/^(width|min-height): [^;]+;?$/.test(s));
    expect(styled).toEqual([]);
  });

  it("the new pull request dialog has no axe violations", async () => {
    await openNew({ head: "feature/dark" });
    expect(await axeViolations(document.body)).toEqual([]);
  }, 30_000);
});
