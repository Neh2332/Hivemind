import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { DiffView, lineNo, lineSide, parseDiff } from "@/components/DiffView";
import { FinishReview } from "@/components/ReviewComments";
import { ApiClient, setApi } from "@/lib/api";
import { on } from "@/lib/bus";
import { applyChange, queryClient } from "@/lib/queries";
import { useToasts } from "@/lib/toast";
import type { TaskSummary } from "@/lib/types";
import { useApp } from "@/store";
import { ReviewView } from "@/views/ReviewView";
import { TaskDrawer } from "@/views/TaskDrawer";
import cases from "../../../tests/fixtures/diff_parse_cases.json";
import { axeViolations } from "./a11y";
import { COMMENTS, FIXTURES } from "./fixtures";

type Call = { method: string; path: string; body: Record<string, unknown> };

class FakeApi extends ApiClient {
  calls: Call[] = [];
  overrides: [RegExp, unknown][] = [];
  extra: Record<string, unknown> = {};
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const b = (body ?? {}) as Record<string, unknown>;
    this.calls.push({ method, path, body: b });
    if (method !== "GET") {
      const posting = method === "POST" && path.endsWith("/comments");
      const notify = (posting && !b.pending) || (path.endsWith("/review") && b.event !== "approve") ? "NOTIFY" : "";
      return { ok: true, message: "done", comment: { ...COMMENTS.comments[0], id: "c9" }, notify, ...this.extra } as T;
    }
    const bare = path.split("?")[0];
    for (const [re, value] of [...this.overrides, ...FIXTURES]) if (re.test(bare)) return structuredClone(value) as T;
    throw new Error(`no fixture for ${path}`);
  }
}

let fake: FakeApi;
let sent: { text: string; submit?: boolean }[];
let off: () => void;

const settle = (ms = 40) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

const click = async (el: Element) => {
  fireEvent.click(el);
  await settle();
};

const type = (el: Element, value: string) => fireEvent.change(el, { target: { value } });

const writes = (suffix: string) => fake.calls.filter((c) => c.method !== "GET" && c.path.endsWith(suffix));

const wrap = (node: ReactNode) =>
  render(
    <QueryClientProvider client={queryClient}>
      {node}
      <Dialogs />
    </QueryClientProvider>,
  );

async function openItem(text: string) {
  wrap(<ReviewView />);
  await settle(60);
  await click(screen.getAllByText(text)[0]);
  await settle();
}

const thread = (id: string) => document.getElementById(`comment-${id}`) as HTMLElement;
const modal = () => document.querySelector(".modal") as HTMLElement;

const task = (extra: Partial<TaskSummary> = {}): TaskSummary => ({
  id: 1,
  title: "Task number 1",
  status: "in_review",
  kind: "dev",
  assignee: "dev",
  branch: "",
  created: "",
  plan_review: "",
  review: "PASS",
  verdict: "PASS",
  plan_approved: false,
  needs_you: [],
  last_status: "in_review",
  ...extra,
});

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  useApp.setState({ slug: "demo" });
  sent = [];
  useToasts.setState({ toasts: [] });
  off = on("terminal:send", (p) => sent.push(p));
});

afterEach(() => {
  off();
  cleanup();
  queryClient.clear();
});

describe("DiffView", () => {
  it("renders no comment buttons without onComment", () => {
    render(<DiffView diff={"@@ -1,2 +1,2 @@\n context\n-old\n+new"} />);
    expect(document.querySelector(".diff-add-comment")).toBeNull();
    expect(document.querySelector(".commentable")).toBeNull();
  });

  it("numbers lines like the server and skips the no-newline marker", () => {
    const lines = parseDiff("@@ -1,2 +1,2 @@\n context\n-old\n\\ No newline at end of file\n+new");
    expect(lines.map((l) => [l.kind, l.a, l.b])).toEqual([
      ["hunk", undefined, undefined],
      ["ctx", 1, 1],
      ["del", 2, undefined],
      ["ctx", undefined, undefined],
      ["add", undefined, 2],
    ]);
  });

  it.each(cases.map((c) => [c.name, c] as const))("matches the server parse: %s", (_name, c) => {
    const got = parseDiff(c.diff)
      .filter((l) => (l.kind === "add" || l.kind === "del" || l.kind === "ctx") && lineNo(l) !== undefined)
      .map((l) => [lineSide(l), lineNo(l), l.text]);
    expect(got).toEqual(c.lines);
  });

  it("keeps a removed SQL comment line and the numbers after it", () => {
    render(<DiffView diff={"--- a/q.sql\n+++ b/q.sql\n@@ -1,2 +1,1 @@\n--- old comment\n-x\n+y"} />);
    expect(Array.from(document.querySelectorAll(".diff-line.del .diff-text")).map((e) => e.textContent)).toEqual(["-- old comment", "x"]);
    expect(Array.from(document.querySelectorAll(".diff-line.del .diff-no")).map((e) => e.textContent)).toEqual(["1", "", "2", ""]);
  });
});

describe("line comments in the code pane", () => {
  it("Add single comment posts at once and tells Claude", async () => {
    await openItem("#1 Task number 1");
    await click(screen.getByRole("button", { name: "Comment on line 2" }));
    type(screen.getByRole("textbox", { name: "New comment on line 2" }), "Rename this");
    await click(screen.getByRole("button", { name: "Add single comment" }));
    expect(writes("/tasks/1/comments").map((c) => c.body)).toEqual([
      { target: "code", path: "src/app.py", line: 2, side: "new", line_text: "new", body: "Rename this", pending: false },
    ]);
    expect(sent).toEqual([{ text: "NOTIFY", submit: true }]);
    expect(screen.queryByRole("textbox", { name: "New comment on line 2" })).toBeNull();
  });

  it("Start a review posts a pending comment and tells Claude nothing", async () => {
    fake.overrides = [[/\/tasks\/\d+\/comments$/, { ...COMMENTS, pending: 0, comments: COMMENTS.comments.filter((c) => c.state !== "pending") }]];
    await openItem("#1 Task number 1");
    await click(screen.getByRole("button", { name: "Comment on line 2" }));
    type(screen.getByRole("textbox", { name: "New comment on line 2" }), "Later");
    await click(screen.getByRole("button", { name: "Start a review" }));
    expect(writes("/tasks/1/comments")[0].body).toMatchObject({ pending: true, line: 2, side: "new" });
    expect(sent).toEqual([]);
  });

  it("cuts line_text by code points, never inside a surrogate pair", async () => {
    const long = `${"x".repeat(1999)}\u{1F600}tail`;
    fake.overrides = [[/\/tasks\/\d+\/diff\/file/, { path: "src/app.py", diff: `@@ -1 +1 @@\n-old\n+${long}` }]];
    await openItem("#1 Task number 1");
    await click(screen.getByRole("button", { name: "Comment on line 1" }));
    type(screen.getByRole("textbox", { name: "New comment on line 1" }), "Long");
    await click(screen.getByRole("button", { name: "Add single comment" }));
    const sentText = writes("/tasks/1/comments")[0].body.line_text as string;
    expect(sentText).toBe(`${"x".repeat(1999)}\u{1F600}`);
    expect(Array.from(sentText)).toHaveLength(2000);
  });

  it("a removed line comments on the old side", async () => {
    await openItem("#1 Task number 1");
    await click(screen.getByRole("button", { name: "Comment on removed line 2" }));
    type(screen.getByRole("textbox", { name: "New comment on removed line 2" }), "Keep it");
    await click(screen.getByRole("button", { name: "Add review comment" }));
    expect(writes("/tasks/1/comments")[0].body).toEqual({ target: "code", path: "src/app.py", line: 2, side: "old", line_text: "old", body: "Keep it", pending: true });
  });

  it("threads sit under their lines and resolve", async () => {
    await openItem("#1 Task number 1");
    const c2 = thread("c2");
    expect(c2.closest(".hm-hunk-below")).toBeTruthy();
    expect(within(c2).getByText("This crashes on an empty list.")).toBeTruthy();
    expect(within(c2).getByText("Fixed with a guard.")).toBeTruthy();
    await click(within(c2).getByRole("button", { name: "Resolve comment on src/app.py line 2" }));
    expect(writes("/comments/c2/resolve").map((c) => c.body)).toEqual([{ resolved: true }]);
  });

  it("outdated threads show above the diff, not under a line", async () => {
    await openItem("#1 Task number 1");
    const c4 = thread("c4");
    expect(c4.closest(".outdated-block")).toBeTruthy();
    expect(c4.closest(".diff-below")).toBeNull();
    expect(within(c4).getByText("! Outdated")).toBeTruthy();
    expect(screen.getByText("Outdated comments on this file (1)")).toBeTruthy();
  });

  it("a pending comment asks before Delete", async () => {
    await openItem("#1 Task number 1");
    const c6 = thread("c6");
    expect(within(c6).getByText("○ Pending")).toBeTruthy();
    expect(within(c6).queryByRole("button", { name: /^Resolve/ })).toBeNull();
    await click(within(c6).getByRole("button", { name: "Delete comment on src/app.py removed line 2" }));
    expect(within(modal()).getByText("Delete this pending comment?")).toBeTruthy();
    expect(writes("/comments/c6")).toEqual([]);
    await click(within(modal()).getByRole("button", { name: "Delete" }));
    expect(writes("/comments/c6").map((c) => c.method)).toEqual(["DELETE"]);
  });

  it("thread buttons name their comment", async () => {
    await openItem("#1 Task number 1");
    const c2 = thread("c2");
    expect(within(c2).getByRole("button", { name: "Reply to comment on src/app.py line 2" }).textContent).toBe("Reply");
    expect(within(c2).getByRole("button", { name: "Resolve comment on src/app.py line 2" }).textContent).toBe("Resolve");
    expect(within(thread("c6")).getByRole("button", { name: "Delete comment on src/app.py removed line 2" }).textContent).toBe("Delete");
    await click(within(c2).getByRole("button", { name: /^Reply to/ }));
    const box = within(thread("c2")).getByRole("textbox", { name: "Reply to comment on src/app.py line 2" });
    expect(document.querySelector(`label[for="${box.id}"]`)?.textContent).not.toMatch(/c2/);
    await click(screen.getByRole("tab", { name: "Conversation (4)" }));
    await click(within(thread("c5")).getByRole("button", { name: "Show general comment" }));
    expect(within(thread("c5")).getByRole("button", { name: "Hide general comment" }).textContent).toBe("Hide");
  });
});

describe("Conversation tab", () => {
  it("lists pending, open, then resolved threads and the review card", async () => {
    await openItem("#1 Task number 1");
    await click(screen.getByRole("tab", { name: "Conversation (4)" }));
    const ids = Array.from(document.querySelectorAll(".conversation .thread")).map((e) => e.id);
    expect(ids).toEqual(["comment-c6", "comment-c1", "comment-c2", "comment-c4", "comment-c5"]);
    expect(screen.getByText("✗ Changes requested")).toBeTruthy();
    expect(screen.getByText("Two problems.")).toBeTruthy();
    expect(screen.getByText("2 comments")).toBeTruthy();
    const c5 = thread("c5");
    expect(within(c5).getByText(/✓ Resolved: Old general remark/)).toBeTruthy();
    await click(within(c5).getByRole("button", { name: "Show general comment" }));
    expect(within(thread("c5")).getByText("Old general remark that is settled.")).toBeTruthy();
    expect(within(thread("c5")).getByRole("button", { name: "Unresolve general comment" })).toBeTruthy();
  });

  it("the comment box posts a general comment", async () => {
    await openItem("#1 Task number 1");
    await click(screen.getByRole("tab", { name: "Conversation (4)" }));
    type(screen.getByRole("textbox", { name: "New comment" }), "Looks good overall");
    await click(screen.getByRole("button", { name: "Comment" }));
    expect(writes("/tasks/1/comments").map((c) => c.body)).toEqual([{ target: "code", body: "Looks good overall", pending: false }]);
    expect(sent).toEqual([{ text: "NOTIFY", submit: true }]);
  });

  it("comment box has a label", async () => {
    await openItem("#1 Task number 1");
    await click(screen.getByRole("tab", { name: "Conversation (4)" }));
    const box = screen.getByRole("textbox", { name: "New comment" });
    const label = document.querySelector(`label[for="${box.id}"]`);
    expect(box.id).not.toBe("");
    expect(label?.textContent).toBe("New comment");
    expect(box.hasAttribute("aria-label")).toBe(false);
  });

  it("a location opens the file in Files changed", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    await openItem("#1 Task number 1");
    await click(screen.getByRole("tab", { name: "Conversation (4)" }));
    await click(screen.getByRole("button", { name: "src/app.py:2" }));
    await settle();
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Files changed (1)");
    expect(document.querySelector(".review-files .list-item.active")?.textContent).toContain("src/app.py");
    expect(scroll).toHaveBeenCalledWith({ block: "center" });
  });

  it("review tabs are a SegmentedTabs tablist linked to their panel", async () => {
    await openItem("#1 Task number 1");
    const list = screen.getByRole("tablist", { name: "Code review" });
    expect(list.classList.contains("hm-seg")).toBe(true);
    const selected = screen.getByRole("tab", { selected: true });
    expect(selected.textContent).toBe("Files changed (1)");
    const panel = screen.getByRole("tabpanel");
    expect(selected.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.getAttribute("aria-labelledby")).toBe(selected.id);
    fireEvent.keyDown(selected, { key: "ArrowRight" });
    await settle();
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Conversation (4)");
    expect(within(screen.getByRole("tabpanel")).getByText("Please add a test for the empty case.")).toBeTruthy();
  });

  it("the review tabs and the Conversation panel pass axe", async () => {
    await openItem("#1 Task number 1");
    await click(screen.getByRole("tab", { name: "Conversation (4)" }));
    expect(await axeViolations(document.body)).toEqual([]);
  }, 30_000);
});

describe("Finish review", () => {
  async function openFinish() {
    await openItem("#1 Task number 1");
    await click(screen.getByRole("button", { name: /Finish review \(1 pending\)/ }));
    return modal();
  }

  it("Comment posts the review and tells Claude", async () => {
    const m = await openFinish();
    expect(within(m).getByText("1 pending comment will be posted.")).toBeTruthy();
    type(within(m).getByLabelText("Summary (optional)"), "Looks off");
    await click(within(m).getByRole("button", { name: /Submit review/ }));
    expect(writes("/tasks/1/review").map((c) => c.body)).toEqual([{ event: "comment", body: "Looks off", target: "code", override: false }]);
    expect(sent).toEqual([{ text: "NOTIFY", submit: true }]);
    expect(modal()).toBeNull();
  });

  it("Request changes posts and tells Claude", async () => {
    const m = await openFinish();
    await click(within(m).getByRole("radio", { name: /^Request changes/ }));
    await click(within(m).getByRole("button", { name: /Submit review/ }));
    expect(writes("/tasks/1/review")[0].body).toMatchObject({ event: "request_changes", target: "code" });
    expect(sent).toEqual([{ text: "NOTIFY", submit: true }]);
  });

  it("Approve confirms with today's texts and tells Claude nothing", async () => {
    const m = await openFinish();
    await click(within(m).getByRole("radio", { name: /^Approve/ }));
    await click(within(m).getByRole("button", { name: /Submit review/ }));
    expect(within(modal()).getByText("Approve task #1?")).toBeTruthy();
    expect(writes("/tasks/1/review")).toEqual([]);
    await click(within(modal()).getByRole("button", { name: "Approve" }));
    expect(writes("/tasks/1/review").map((c) => c.body)).toEqual([{ event: "approve", body: "", target: "code", override: false }]);
    expect(sent).toEqual([]);
  });

  it("cancelling the confirm posts nothing and keeps the summary", async () => {
    const m = await openFinish();
    type(within(m).getByLabelText("Summary (optional)"), "Ship it");
    await click(within(m).getByRole("radio", { name: /^Approve/ }));
    await click(within(m).getByRole("button", { name: /Submit review/ }));
    await click(within(modal()).getByRole("button", { name: "Cancel" }));
    expect(writes("/tasks/1/review")).toEqual([]);
    await click(screen.getByRole("button", { name: /Finish review/ }));
    expect((within(modal()).getByLabelText("Summary (optional)") as HTMLTextAreaElement).value).toBe("Ship it");
  });

  it("counts only the pending comments of its own target", async () => {
    const plan = { ...COMMENTS.comments[0], id: "c8", target: "plan", state: "pending", body: "Plan nit" };
    fake.overrides = [[/\/tasks\/\d+\/comments$/, { ...COMMENTS, pending: 2, comments: [...COMMENTS.comments, plan] }]];
    wrap(<FinishReview slug="demo" t={task()} target="code" branchMode={false} />);
    await settle(60);
    expect(screen.getByRole("button", { name: "Finish review (1 pending)" })).toBeTruthy();
    cleanup();
    wrap(<FinishReview slug="demo" t={task({ status: "plan_review" })} target="plan" branchMode={false} />);
    await settle(60);
    expect(screen.getByRole("button", { name: "Finish review (1 pending)" })).toBeTruthy();
  });

  it("shows the warning when the comments could not be posted", async () => {
    fake.extra = { detail: "The task is now changes_requested, but the comments are still pending: disk full Finish review again to post them." };
    const m = await openFinish();
    await click(within(m).getByRole("radio", { name: /^Request changes/ }));
    await click(within(m).getByRole("button", { name: /Submit review/ }));
    const toasts = useToasts.getState().toasts;
    expect(toasts.map((t) => [t.kind, t.title])).toEqual([["warning", "done"]]);
    expect(toasts[0].body).toContain("still pending: disk full");
    expect(sent).toEqual([{ text: "NOTIFY", submit: true }]);
  });

  it("only Comment is allowed while the task is not in review", async () => {
    wrap(<FinishReview slug="demo" t={task({ status: "in_progress" })} target="code" branchMode={false} />);
    await settle(60);
    await click(screen.getByRole("button", { name: /Finish review/ }));
    const m = modal();
    expect((within(m).getByRole("radio", { name: /^Approve/ }) as HTMLInputElement).disabled).toBe(true);
    expect((within(m).getByRole("radio", { name: /^Request changes/ }) as HTMLInputElement).disabled).toBe(true);
    expect((within(m).getByRole("radio", { name: /^Comment/ }) as HTMLInputElement).disabled).toBe(false);
    expect(within(m).getAllByText("Only while the task waits for your review.")).toHaveLength(2);
  });

  it("Submit review is disabled for Comment with nothing to post", async () => {
    fake.overrides = [[/\/tasks\/\d+\/comments$/, { ...COMMENTS, pending: 0, comments: [] }]];
    wrap(<FinishReview slug="demo" t={task()} target="code" branchMode={false} />);
    await settle(60);
    await click(screen.getByRole("button", { name: "Finish review" }));
    const m = modal();
    expect(within(m).getByText("No pending comments.")).toBeTruthy();
    expect((within(m).getByRole("button", { name: /Submit review/ }) as HTMLButtonElement).disabled).toBe(true);
    type(within(m).getByLabelText("Summary (optional)"), "A note");
    expect((within(m).getByRole("button", { name: /Submit review/ }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("plan pane and task drawer", () => {
  it("plan pane has a Conversation tab and Approve plan needs no confirm", async () => {
    await openItem("#4 Task number 4");
    expect(screen.getByRole("tab", { name: "Conversation (4)" })).toBeTruthy();
    await click(screen.getByRole("button", { name: /Approve plan/ }));
    expect(modal()).toBeNull();
    expect(writes("/tasks/4/review")[0].body).toMatchObject({ event: "approve", target: "plan" });
  });

  it("TaskDrawer's Finish review counts only the target it submits", async () => {
    const plan = { ...COMMENTS.comments[0], id: "c8", target: "plan", state: "pending", body: "Plan nit" };
    fake.overrides = [[/\/tasks\/\d+\/comments$/, { ...COMMENTS, pending: 2, comments: [...COMMENTS.comments, plan] }]];
    wrap(<TaskDrawer id={1} onClose={() => undefined} />);
    await settle(60);
    await click(screen.getByRole("tab", { name: /^Conversation/ }));
    await click(screen.getByRole("button", { name: "Finish review (1 pending)" }));
    await click(within(modal()).getByRole("button", { name: /Submit review/ }));
    expect(writes("/tasks/1/review")[0].body).toMatchObject({ event: "comment", target: "code" });
  });

  it("TaskDrawer shows a Conversation tab with the count and threads", async () => {
    wrap(<TaskDrawer id={1} onClose={() => undefined} />);
    await settle(60);
    const tab = screen.getByRole("tab", { name: /^Conversation/ });
    expect(tab.textContent).toBe("Conversation4");
    await click(tab);
    expect(screen.getByText("Please add a test for the empty case.")).toBeTruthy();
    expect(screen.getAllByText("code", { selector: ".thread-loc .badge" }).length).toBeGreaterThan(0);
  });
});

describe("live updates", () => {
  it("reviews and events topics refresh the comments", () => {
    for (const topic of ["reviews", "events"]) {
      const spy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue(undefined);
      applyChange("demo", [topic]);
      const keys = spy.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown[] }).queryKey));
      spy.mockRestore();
      expect(keys).toContain(JSON.stringify(["reviews", "demo"]));
    }
  });
});
