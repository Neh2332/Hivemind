import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { useDialogs } from "@/lib/dialogs";
import { queryClient } from "@/lib/queries";
import { useToasts } from "@/lib/toast";
import { useApp } from "@/store";
import { PlansView } from "@/views/PlansView";
import { axeViolations } from "./a11y";
import { FIXTURES, PLAN_DETAIL, PLAN_LIST } from "./fixtures";

interface Call {
  method: string;
  path: string;
  body?: unknown;
}

class FakeApi extends ApiClient {
  calls: Call[] = [];
  overrides: [RegExp, unknown][] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    this.calls.push({ method, path, body });
    const bare = path.split("?")[0];
    for (const [re, value] of [...this.overrides, ...FIXTURES]) {
      if (!re.test(bare)) continue;
      if (value instanceof Error) throw value;
      return structuredClone(value) as T;
    }
    if (method !== "GET") return { ok: true, message: "done" } as T;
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
  useApp.setState({ slug: "demo", view: "plans", openTask: null, openPlan: null });
  useToasts.setState({ toasts: [] });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

async function show() {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <PlansView />
    </QueryClientProvider>,
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  return view;
}

const rowTitles = () => Array.from(document.querySelectorAll(".list-item")).map((el) => el.querySelector(".truncate")?.textContent);
const listGets = () => fake.calls.filter((c) => c.method === "GET" && c.path === "/api/ws/demo/plans").length;

describe("plans view", () => {
  it("lists plans newest first with source, date and task status", async () => {
    await show();
    expect(rowTitles()).toEqual(["Login flow plan", "Claude plan: caching", "Old plan"]);
    const items = Array.from(document.querySelectorAll(".list-item"));
    expect(items[0].textContent).toMatch(/Task/);
    expect(items[0].textContent).toMatch(/1m ago · task 7 · In progress/);
    expect(items[1].textContent).toMatch(/Claude Code/);
    expect(items[1].textContent).toMatch(/1h ago/);
    expect(items[2].textContent).toMatch(/3d ago · task removed/);
  });

  it("filters by search text", async () => {
    await show();
    fireEvent.change(screen.getByPlaceholderText("Search plans and tasks"), { target: { value: "caching" } });
    expect(rowTitles()).toEqual(["Claude plan: caching"]);
    fireEvent.change(screen.getByPlaceholderText("Search plans and tasks"), { target: { value: "zzz" } });
    expect(rowTitles()).toEqual([]);
    expect(screen.getByText("No plans match.")).toBeTruthy();
  });

  it("filters by source", async () => {
    await show();
    const select = screen.getByRole("combobox", { name: "Plan source" });
    fireEvent.change(select, { target: { value: "claude" } });
    expect(rowTitles()).toEqual(["Claude plan: caching"]);
    fireEvent.change(select, { target: { value: "task" } });
    expect(rowTitles()).toEqual(["Login flow plan", "Old plan"]);
    expect(screen.getByRole("option", { name: "All sources" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Hivemind tasks" })).toBeTruthy();
  });

  it("loads the selected plan and renders its markdown", async () => {
    await show();
    expect(fake.calls.some((c) => c.method === "GET" && c.path === "/api/ws/demo/plans/task/0007-login-flow")).toBe(true);
    expect(await screen.findAllByRole("heading", { level: 2, name: "Login flow plan" })).toHaveLength(2);
    expect(screen.queryAllByRole("heading", { level: 1 }).filter((h) => h.closest(".markdown, .prose"))).toHaveLength(0);
    expect(screen.getByText("Step one")).toBeTruthy();
    fireEvent.click(screen.getByText("Claude plan: caching"));
    await waitFor(() => expect(fake.calls.some((c) => c.path === "/api/ws/demo/plans/claude/steady-dazzling-nova")).toBe(true));
  });

  it("opens the linked task in the drawer and stays on plans", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Task 7: Login flow" }));
    expect(useApp.getState().openTask).toBe(7);
    expect(useApp.getState().view).toBe("plans");
  });

  it("opens the plan in the editor", async () => {
    fake.overrides.push([/\/plans\/task\/0007-login-flow\/open$/, { ok: true, message: "Opened in Zed." }]);
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Open in editor" }));
    await waitFor(() => expect(useToasts.getState().toasts.some((t) => t.title === "Opened in Zed.")).toBe(true));
    expect(fake.calls.some((c) => c.method === "POST" && c.path === "/api/ws/demo/plans/task/0007-login-flow/open")).toBe(true);
  });

  it("copies the absolute path", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Copy path" }));
    expect(writeText).toHaveBeenCalledWith("C:/demo/.hivemind/plans/0007-login-flow.md");
    await waitFor(() => expect(useToasts.getState().toasts.some((t) => t.title === "Copied the path")).toBe(true));
  });

  it("explains where plans come from when there are none", async () => {
    fake.overrides.push([/\/plans$/, { ...PLAN_LIST, plans: [] }]);
    const { container } = await show();
    expect(screen.getByRole("heading", { level: 2, name: "No plans yet" })).toBeTruthy();
    expect(screen.getByText(/Claude Code plans appear after you use plan mode \(Shift\+Tab\) in this workspace\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New task…" }));
    expect(useDialogs.getState().named).toBe("new-task");
    expect(await axeViolations(container)).toEqual([]);
  });

  it("the empty state names the folders and the Refresh hint for a partial scan", async () => {
    fake.overrides.push([/\/plans$/, { ...PLAN_LIST, plans: [], claude: { folders: ["plans", "~/.claude/plans"], partial: true } }]);
    await show();
    const empty = screen.getByRole("heading", { level: 2, name: "No plans yet" }).parentElement!;
    expect(empty.textContent).toMatch(/Claude Code plans come from plans, ~\/\.claude\/plans, matched to this workspace's Claude sessions\./);
    expect(empty.textContent).toMatch(/Some older sessions are not checked yet; press Refresh\./);
  });

  it("says the plan is gone on a 404", async () => {
    fake.overrides.push([/\/plans\/task\/0007-login-flow$/, new ApiError(404, "That plan is gone. Refresh the list.")]);
    await show();
    expect(await screen.findByText("This plan is gone. It was deleted or moved.")).toBeTruthy();
  });

  it("shows the error when the list fails to load", async () => {
    fake.overrides.push([/\/plans$/, new ApiError(500, "The plans folder could not be read.")]);
    render(
      <QueryClientProvider client={queryClient}>
        <PlansView />
      </QueryClientProvider>,
    );
    const alert = await screen.findByRole("alert", {}, { timeout: 4000 });
    expect(alert.textContent).toMatch(/Couldn't load the plans/);
    expect(within(alert).getByText("The plans folder could not be read.")).toBeTruthy();
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("shows the truncation notes", async () => {
    fake.overrides.push([/\/plans\/(task|claude)\/[A-Za-z0-9_-]+$/, { ...PLAN_DETAIL, truncated: true }]);
    fake.overrides.push([/\/plans$/, { ...PLAN_LIST, truncated: true }]);
    await show();
    expect(screen.getByText("Showing the newest 2,000 plans.")).toBeTruthy();
    expect(await screen.findByText("This plan is over 1 MB. Showing the first 1 MB; open it in your editor for the rest.")).toBeTruthy();
  });

  it("names the folders, hints when partial and refetches on Refresh", async () => {
    fake.overrides.push([/\/plans$/, { ...PLAN_LIST, claude: { folders: ["plans", "~/.claude/plans"], partial: true } }]);
    await show();
    expect(screen.getByText(/Claude Code plans come from plans, ~\/\.claude\/plans, matched to this workspace's Claude sessions\./)).toBeTruthy();
    expect(screen.getByText(/Some older sessions are not checked yet; press Refresh\./)).toBeTruthy();
    const before = listGets();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(listGets()).toBeGreaterThan(before));
  });

  it("shows statuses as words", async () => {
    await show();
    expect([...document.querySelectorAll(".hv-status")].map((el) => el.textContent)).toEqual(["● In progress"]);
    expect(screen.getByText("plan review: PASS")).toBeTruthy();
    expect(screen.getByText("plan approved")).toBeTruthy();
  });

  it("plans has no axe violations", async () => {
    const { container } = await show();
    await screen.findByText("Step one");
    expect(await axeViolations(container)).toEqual([]);
  });

  it("rows are buttons in a list, picked with arrow keys and Enter", async () => {
    const user = userEvent.setup();
    await show();
    const list = screen.getByRole("list", { name: "Plans" });
    const rows = within(list).getAllByRole("button");
    expect(rows.map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    expect(rows[0].getAttribute("aria-current")).toBe("true");
    rows[0].focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(rows[1]);
    await user.keyboard("{Enter}");
    expect(rows[1].getAttribute("aria-current")).toBe("true");
    await waitFor(() => expect(fake.calls.some((c) => c.path === "/api/ws/demo/plans/claude/steady-dazzling-nova")).toBe(true));
  });

  it("opens the plan the Home tile asked for", async () => {
    useApp.setState({ openPlan: "claude/steady-dazzling-nova" });
    await show();
    const row = within(screen.getByRole("list", { name: "Plans" })).getByRole("button", { name: /Claude plan: caching/ });
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(fake.calls.some((c) => c.method === "GET" && c.path === "/api/ws/demo/plans/claude/steady-dazzling-nova")).toBe(true);
    expect(useApp.getState().openPlan).toBeNull();
  });

  it("counts numbered checklist steps", async () => {
    fake.overrides.push([/\/plans\/task\/0007-login-flow$/, { ...PLAN_DETAIL, markdown: "# Login flow plan\n\n1. [x] a\n2. [ ] b" }]);
    await show();
    const meter = await screen.findByRole("meter", { name: "Plan progress" });
    expect(meter.getAttribute("aria-valuetext")).toBe("1 of 2 steps done");
    expect(within(screen.getByRole("list", { name: "Plan steps" })).getAllByRole("listitem")).toHaveLength(2);
  });

  it("the plan text is held to a readable measure", async () => {
    await show();
    await screen.findByText("Step one");
    expect(document.querySelector(".markdown.prose")).toBeTruthy();
  });
});
