import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { on } from "@/lib/bus";
import { applyChange, queryClient } from "@/lib/queries";
import { useApp } from "@/store";
import { HomeColumn } from "@/views/HomeColumn";
import { axeViolations } from "./a11y";
import { FIXTURES, PLAN_DETAIL, PLAN_LIST } from "./fixtures";

let pullsError = "";
let noApprovals = false;
let noNotes = false;
let created = false;
let calls: { method: string; path: string; body?: unknown }[] = [];
let overrides: [RegExp, unknown][] = [];
const PENDING = Symbol("pending");

class FakeApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const bare = path.split("?")[0];
    calls.push({ method, path: bare, body });
    for (const [re, value] of overrides) {
      if (!re.test(bare)) continue;
      if (value === PENDING) return new Promise<T>(() => {});
      if (value instanceof Error) throw value;
      return structuredClone(value) as T;
    }
    if (method === "POST" && bare.endsWith("/notes")) created = true;
    if (method === "POST" && bare.endsWith("/notes")) return { id: "fresh", title: "Untitled", updated: Date.now() / 1000, preview: "", size: 0 } as T;
    if (method === "PUT" && bare.includes("/notes/")) return { id: "inbox", title: "Inbox", updated: Date.now() / 1000, preview: "", size: 0 } as T;
    if (method !== "GET") return { message: "ok" } as T;
    if (bare.endsWith("/notes") && noNotes) return [] as T;
    const fresh = { id: "fresh", title: "Untitled", updated: Date.now() / 1000 + 10, preview: "", size: 0 };
    if (created && bare.endsWith("/notes")) return [fresh, ...(FIXTURES.find(([re]) => re.test(bare))![1] as unknown[])] as T;
    if (created && bare.endsWith("/notes/fresh")) return { ...fresh, body: "" } as T;
    if (bare.endsWith("/approvals") && noApprovals) return [] as T;
    if (bare.endsWith("/github/pulls")) return { pulls: [], error: pullsError } as T;
    for (const [re, value] of FIXTURES) if (re.test(bare)) return structuredClone(value) as T;
    throw new Error(`no fixture for ${path}`);
  }
}

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });

const mount = async () => {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <HomeColumn />
    </QueryClientProvider>,
  );
  await settle();
  return view;
};

beforeEach(() => {
  setApi(new FakeApi());
  pullsError = "";
  noApprovals = false;
  noNotes = false;
  created = false;
  calls = [];
  overrides = [];
  useApp.setState({ slug: "demo", view: "chat", openPlan: null });
});

const TASK_DETAIL = /\/plans\/task\/0007-login-flow$/;
const planTile = () => screen.getByRole("button", { name: /^Plan/ });
const detail = (markdown: string, extra: Record<string, unknown> = {}) => ({ ...PLAN_DETAIL, markdown, truncated: false, ...extra });
const withPlans = (plans: unknown[]) => ({ ...PLAN_LIST, plans });
const taskPlan = (name: string, title: string, age: number, status: string) => ({
  ...PLAN_LIST.plans[0],
  name,
  title,
  modified: Date.now() / 1000 - age,
  task: { id: 8, title: "t", status, plan_review: "PASS", plan_approved: true },
});
const listGets = () => calls.filter((c) => c.method === "GET" && c.path === "/api/ws/demo/plans").length;

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("HomeColumn", () => {
  it("lists the waiting approvals", async () => {
    await mount();
    const region = screen.getByRole("region", { name: "Waiting for approval" });
    expect(within(region).getByText("dev would like to run a command")).toBeTruthy();
    expect(within(region).getByText("git push")).toBeTruthy();
  });

  it("hides the approvals region when none are waiting", async () => {
    noApprovals = true;
    await mount();
    expect(screen.queryByRole("region", { name: "Waiting for approval" })).toBeNull();
  });

  it("shows every overview agent with a status word", async () => {
    await mount();
    const list = screen.getByRole("list", { name: "Agents" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(within(list).getByText("Explorer")).toBeTruthy();
    expect(within(list).getByText("Idle")).toBeTruthy();
  });

  it("focuses the terminal for the manager and opens the team from All agents", async () => {
    await mount();
    let focused = 0;
    const off = on("terminal:focus", () => focused++);
    const user = userEvent.setup();
    await user.click(within(screen.getByRole("list", { name: "Agents" })).getByRole("button", { name: /Manager/ }));
    off();
    expect(focused).toBe(1);
    await user.click(screen.getByRole("button", { name: "All agents" }));
    expect(useApp.getState().view).toBe("team");
  });

  it("shows steps done for the plan in progress and opens it in Plans", async () => {
    overrides.push([TASK_DETAIL, detail("# Login flow plan\n\n- [x] One\n- [ ] Two\n- [x] Three")]);
    await mount();
    const tile = planTile();
    expect(tile.textContent).toContain("2 of 3");
    expect(tile.textContent).toContain("steps done in");
    expect(tile.textContent).toContain("Login flow plan");
    const meter = within(tile).getByRole("meter", { name: "Plan steps done" });
    expect(meter.getAttribute("aria-valuenow")).toBe("2");
    expect(meter.getAttribute("aria-valuemax")).toBe("3");
    expect(meter.getAttribute("aria-valuetext")).toBe("67%");
    await userEvent.setup().click(tile);
    expect(useApp.getState().view).toBe("plans");
    expect(useApp.getState().openPlan).toBe("task/0007-login-flow");
  });

  it("says when the plan has no checklist", async () => {
    await mount();
    const tile = planTile();
    expect(tile.textContent).toContain("No checklist");
    expect(tile.textContent).toContain("Login flow plan");
    expect(within(tile).queryByRole("meter")).toBeNull();
    await userEvent.setup().click(tile);
    expect(useApp.getState().openPlan).toBe("task/0007-login-flow");
  });

  it("says no plan is in progress", async () => {
    const done = { ...PLAN_LIST.plans[0], task: { id: 7, title: "Login flow", status: "done", plan_review: "PASS", plan_approved: true } };
    const old = { ...PLAN_LIST.plans[1], modified: Date.now() / 1000 - 8 * 86400 };
    overrides.push([/\/plans$/, withPlans([done, old])]);
    await mount();
    const tile = planTile();
    expect(tile.textContent).toContain("None");
    expect(tile.textContent).toContain("No plan in progress");
    expect(calls.some((c) => /\/plans\/(task|claude)\//.test(c.path))).toBe(false);
    await userEvent.setup().click(tile);
    expect(useApp.getState().view).toBe("plans");
    expect(useApp.getState().openPlan).toBeNull();
  });

  it("falls back to a recent Claude Code plan", async () => {
    overrides.push([/\/plans$/, withPlans([PLAN_LIST.plans[1]])]);
    overrides.push([/\/plans\/claude\/steady-dazzling-nova$/, detail("# Claude plan: caching\n\n1. [x] a\n2. [ ] b", { source: "claude", name: "steady-dazzling-nova", title: "Claude plan: caching" })]);
    await mount();
    const tile = planTile();
    expect(tile.textContent).toContain("1 of 2");
    expect(tile.textContent).toContain("Claude plan: caching");
    await userEvent.setup().click(tile);
    expect(useApp.getState().openPlan).toBe("claude/steady-dazzling-nova");
  });

  it("picks the plan changed last when two tasks are in progress", async () => {
    overrides.push([/\/plans$/, withPlans([taskPlan("0008-a", "A", 600, "in_progress"), taskPlan("0009-b", "B", 60, "in_progress")])]);
    overrides.push([/\/plans\/task\/0009-b$/, detail("# B\n\n- [ ] x", { name: "0009-b", title: "B" })]);
    await mount();
    expect(calls.some((c) => c.method === "GET" && c.path === "/api/ws/demo/plans/task/0009-b")).toBe(true);
    expect(calls.some((c) => c.path === "/api/ws/demo/plans/task/0008-a")).toBe(false);
  });

  it("says it is loading before the plans arrive", async () => {
    overrides.push([/\/plans$/, PENDING]);
    await mount();
    expect(planTile().textContent).toContain("Loading plans…");
  });

  it("says it is counting while the plan loads", async () => {
    overrides.push([TASK_DETAIL, PENDING]);
    await mount();
    const text = planTile().textContent;
    expect(text).toContain("Counting steps in");
    expect(text).toContain("Login flow plan");
  });

  it("says the plans could not be loaded", async () => {
    overrides.push([/\/plans$/, new ApiError(500, "boom")]);
    render(
      <QueryClientProvider client={queryClient}>
        <HomeColumn />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Couldn't load the plans.", {}, { timeout: 4000 })).toBeTruthy();
  });

  it("says the plan is gone on a 404 and reloads the list", async () => {
    overrides.push([TASK_DETAIL, new ApiError(404, "That plan is gone. Refresh the list.")]);
    await mount();
    await settle();
    expect(planTile().textContent).toContain("This plan is gone. It was deleted or moved.");
    expect(listGets()).toBe(2);
  });

  it("says the plan could not be read", async () => {
    overrides.push([TASK_DETAIL, new ApiError(500, "disk")]);
    await mount();
    const text = planTile().textContent;
    expect(text).toContain("Couldn't read");
    expect(text).toContain("Login flow plan");
  });

  it("says the count covers the first 1 MB of a cut plan", async () => {
    overrides.push([TASK_DETAIL, detail("# Login flow plan\n\n- [x] a\n- [ ] b", { truncated: true })]);
    await mount();
    expect(planTile().textContent).toContain("steps done in the first 1 MB of");
  });

  it("updates when the plan file changes", async () => {
    overrides.push([TASK_DETAIL, detail("# Login flow plan\n\n- [x] a\n- [ ] b\n- [ ] c")]);
    await mount();
    expect(planTile().textContent).toContain("1 of 3");
    overrides.unshift([TASK_DETAIL, detail("# Login flow plan\n\n- [x] a\n- [x] b\n- [ ] c")]);
    act(() => applyChange("demo", ["tasks"]));
    await settle();
    expect(planTile().textContent).toContain("2 of 3");
  });

  it("clamps a long title but keeps it in the name", async () => {
    const title = `Long ${"title ".repeat(40)}end`;
    overrides.push([/\/plans$/, withPlans([{ ...PLAN_LIST.plans[0], title }])]);
    overrides.push([TASK_DETAIL, detail("# x\n\n- [ ] a", { title })]);
    await mount();
    const tile = planTile();
    expect(tile.querySelector(".home-col-plan-title")?.textContent).toBe(title);
    expect(tile.textContent).toContain(title);
  });

  it("shows open pull requests and opens the pull request list", async () => {
    await mount();
    const tile = screen.getByRole("button", { name: /Pull requests/ });
    expect(tile.textContent).toContain("open for this repository");
    await userEvent.setup().click(tile);
    expect(useApp.getState().view).toBe("github");
  });

  it("says GitHub is not set up when the pull request call reports an error", async () => {
    pullsError = "gh is not installed";
    await mount();
    const tile = screen.getByRole("button", { name: /Pull requests/ });
    expect(tile.textContent).toContain("GitHub isn't set up for this workspace.");
    expect(tile.textContent).toContain("—");
  });

  it("shows the latest note in an editable box", async () => {
    await mount();
    const region = screen.getByRole("region", { name: "Notes" });
    const box = within(region).getByLabelText("Note text") as HTMLTextAreaElement;
    expect(box.value).toBe("- first idea about caching");
    expect(within(region).getByText("Inbox")).toBeTruthy();
    expect(within(region).getByRole("status").textContent).toMatch(/Saved/);
  });

  it("saves edits through the notes API and says so in words", async () => {
    await mount();
    const region = screen.getByRole("region", { name: "Notes" });
    const box = within(region).getByLabelText("Note text") as HTMLTextAreaElement;
    const user = userEvent.setup();
    await user.type(box, " more");
    expect(within(region).getByRole("status").textContent).toContain("Unsaved");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 900));
    });
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.path).toBe("/api/ws/demo/notes/inbox");
    expect(put?.body).toEqual({ title: "Inbox", body: "- first idea about caching more" });
    expect(within(region).getByRole("status").textContent).toMatch(/Saved/);
  });

  it("typing in the notes box does not reach the terminal or the shortcuts", async () => {
    await mount();
    let sent = 0;
    const off = on("terminal:send", () => sent++);
    const seen: string[] = [];
    const spy = (e: KeyboardEvent) => seen.push(e.key);
    window.addEventListener("keydown", spy);
    await userEvent.setup().type(within(screen.getByRole("region", { name: "Notes" })).getByLabelText("Note text"), "hello");
    window.removeEventListener("keydown", spy);
    off();
    expect(sent).toBe(0);
    expect(useApp.getState().view).toBe("chat");
    expect(useApp.getState().palette ?? null).toBeNull();
    expect(seen).toContain("h");
  });

  it("New note creates a note and opens it for typing", async () => {
    await mount();
    await userEvent.setup().click(screen.getByRole("button", { name: "New note" }));
    await settle();
    const post = calls.find((c) => c.method === "POST" && c.path.endsWith("/notes"));
    expect(post?.body).toEqual({ title: "Untitled", body: "" });
    expect(calls.some((c) => c.method === "GET" && c.path.endsWith("/notes/fresh"))).toBe(true);
    const box = within(screen.getByRole("region", { name: "Notes" })).getByLabelText("Note text");
    expect(document.activeElement).toBe(box);
  });

  it("All notes opens the Notes view", async () => {
    await mount();
    await userEvent.setup().click(screen.getByRole("button", { name: "All notes" }));
    expect(useApp.getState().view).toBe("notes");
  });

  it("creates the first note on first input when there are none", async () => {
    noNotes = true;
    await mount();
    const region = screen.getByRole("region", { name: "Notes" });
    const box = within(region).getByLabelText("Note text") as HTMLTextAreaElement;
    expect(box.value).toBe("");
    await userEvent.setup().type(box, "a");
    await settle();
    const posts = calls.filter((c) => c.method === "POST" && c.path.endsWith("/notes"));
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toEqual({ title: "Untitled", body: "a" });
  });

  it("has no axe violations", async () => {
    const first = await mount();
    expect(await axeViolations(first.container)).toEqual([]);
    cleanup();
    queryClient.clear();
    overrides.push([TASK_DETAIL, detail("# Login flow plan\n\n- [x] a\n- [ ] b")]);
    const steps = await mount();
    expect(planTile().textContent).toContain("1 of 2");
    expect(await axeViolations(steps.container)).toEqual([]);
    cleanup();
    queryClient.clear();
    overrides.length = 0;
    overrides.push([/\/plans$/, withPlans([])]);
    const none = await mount();
    expect(planTile().textContent).toContain("No plan in progress");
    expect(await axeViolations(none.container)).toEqual([]);
  });

  it("has no axe violations with no notes yet", async () => {
    noNotes = true;
    const { container } = await mount();
    expect(await axeViolations(container)).toEqual([]);
  });
});
