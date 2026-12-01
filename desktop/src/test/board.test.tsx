import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { useDialogs } from "@/lib/dialogs";
import { queryClient } from "@/lib/queries";
import { useApp } from "@/store";
import { BoardView } from "@/views/BoardView";
import { axeViolations } from "./a11y";
import { FIXTURES } from "./fixtures";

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
    if (method === "GET") {
      for (const [re, value] of [...this.overrides, ...FIXTURES]) {
        if (!re.test(bare)) continue;
        if (value instanceof Error) throw value;
        return structuredClone(value) as T;
      }
      throw new Error(`no fixture for ${path}`);
    }
    return { ok: true, message: "done" } as T;
  }
}

let fake: FakeApi;

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  useApp.setState({ slug: "demo", view: "board", openTask: null });
  useDialogs.setState({ confirm: null, named: null });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

async function show() {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <BoardView />
      <Dialogs />
    </QueryClientProvider>,
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  return view;
}

const card = (id: number) => screen.getByRole("button", { name: new RegExp(`^#${id} `) });

describe("board", () => {
  it("the Build tab switches the route and the build route lands on it", async () => {
    await show();
    expect(screen.getByRole("tab", { name: "Board" }).getAttribute("aria-selected")).toBe("true");
    await userEvent.setup().click(screen.getByRole("tab", { name: "Build" }));
    expect(useApp.getState().view).toBe("build");
    cleanup();
    await show();
    expect(screen.getByRole("tab", { name: "Build" }).getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByRole("button", { name: /Build next task/ })).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 2, name: /^Backlog/ })).toBeNull();
  });

  it("board has no axe violations", async () => {
    const { container } = await show();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("columns are h2 headings with a count", async () => {
    await show();
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(["Backlog1 task", "In progress2 tasks", "In review1 task", "Needs approval0 tasks", "Done0 tasks"]);
  });

  it("cards show status as a symbol and a word", async () => {
    await show();
    expect(within(card(3)).getByText("Backlog", { selector: ".hv-status, .hv-status *", exact: false })).toBeTruthy();
    expect(card(3).querySelector(".hv-status [aria-hidden='true']")?.textContent).toBe("○");
  });

  it("cards open with Enter and Space", async () => {
    const user = userEvent.setup();
    await show();
    card(3).focus();
    await user.keyboard("{Enter}");
    expect(useApp.getState().openTask).toBe(3);
    act(() => useApp.getState().showTask(null));
    card(2).focus();
    await user.keyboard(" ");
    expect(useApp.getState().openTask).toBe(2);
  });

  it("arrow keys move across cards and columns", async () => {
    const user = userEvent.setup();
    await show();
    card(3).focus();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(card(4));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(card(2));
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(card(4));
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(card(1));
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(card(4));
    expect([3, 4, 2, 1].filter((id) => card(id).tabIndex === 0)).toEqual([4]);
  });

  it("Move to… moves a card after confirm", async () => {
    const user = userEvent.setup();
    await show();
    await user.click(screen.getByRole("button", { name: "Move #3 Task number 3 to…" }));
    const menu = screen.getByRole("menu");
    expect(within(menu).queryByRole("menuitem", { name: "Backlog" })).toBeNull();
    await user.click(within(menu).getByRole("menuitem", { name: "Done" }));
    const dialog = await screen.findByRole("dialog", { name: "Move task #3 to Done?" });
    expect(fake.calls.some((c) => c.method === "POST")).toBe(false);
    await user.click(within(dialog).getByRole("button", { name: "Move to Done" }));
    await waitFor(() => expect(fake.calls.filter((c) => c.method === "POST")).toEqual([{ method: "POST", path: "/api/ws/demo/tasks/3/move", body: { status: "done" } }]));
  });

  it("Move to… a plain column moves without a confirm", async () => {
    const user = userEvent.setup();
    await show();
    await user.click(screen.getByRole("button", { name: "Move #3 Task number 3 to…" }));
    await user.click(screen.getByRole("menuitem", { name: "In progress" }));
    await waitFor(() => expect(fake.calls.filter((c) => c.method === "POST").map((c) => c.body)).toEqual([{ status: "in_progress" }]));
    expect(useDialogs.getState().confirm).toBeNull();
  });

  it("focus follows a moved card", async () => {
    const user = userEvent.setup();
    await show();
    const board = structuredClone(FIXTURES.find(([re]) => re.test("/api/ws/demo/tasks"))![1]) as { tasks: { id: number; status: string }[] };
    board.tasks.find((t) => t.id === 3)!.status = "in_progress";
    fake.overrides.push([/\/tasks$/, board]);
    await user.click(screen.getByRole("button", { name: "Move #3 Task number 3 to…" }));
    await user.click(screen.getByRole("menuitem", { name: "In progress" }));
    await waitFor(() => expect(document.activeElement).toBe(card(3)));
    expect(card(3).closest("section")?.getAttribute("aria-labelledby")).toBe("board-col-in-progress");
    expect(card(3).getAttribute("data-task")).toBe("3");
  });

  it("Move to… offers every column while Done is hidden", async () => {
    const user = userEvent.setup();
    await show();
    await user.click(screen.getByRole("checkbox", { name: "Done column" }));
    expect(screen.queryByRole("heading", { level: 2, name: /^Done/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Move #3 Task number 3 to…" }));
    expect(within(screen.getByRole("menu")).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["In progress", "In review", "Needs approval", "Done"]);
  });

  it("row actions include the item name", async () => {
    await show();
    for (const id of [1, 2, 3, 4]) expect(screen.getByRole("button", { name: `Move #${id} Task number ${id} to…` })).toBeTruthy();
  });

  it("board columns are a 2D scroll surface", async () => {
    const { container } = await show();
    expect(container.querySelector("[data-scroll-2d]")?.querySelector(".board")).toBeTruthy();
  });

  it("empty board offers New task", async () => {
    const user = userEvent.setup();
    fake.overrides.push([/\/tasks$/, { tasks: [], columns: [{ title: "Backlog", statuses: ["backlog"] }], errors: [] }]);
    const { container } = await show();
    expect(screen.getByRole("heading", { name: "No tasks yet" })).toBeTruthy();
    expect(container.querySelector(".board")).toBeNull();
    const button = screen.getByRole("button", { name: "New task…" });
    expect(button.getAttribute("title")).toBe("New task… (Ctrl+Shift+N)");
    await user.click(button);
    expect(useDialogs.getState().named).toBe("new-task");
    expect(await axeViolations(container)).toEqual([]);
  });

  it("one primary action", async () => {
    const { container } = await show();
    expect(container.querySelectorAll(".hm-btn--primary")).toHaveLength(1);
  });

  it("a load error says what happened and offers Try again", async () => {
    fake.overrides.push([/\/tasks$/, new ApiError(500, "The tasks folder could not be read.")]);
    const user = userEvent.setup();
    await show();
    const alert = await screen.findByRole("alert", {}, { timeout: 4000 });
    expect(alert.textContent).toMatch(/Couldn't load the tasks/);
    expect(alert.textContent).toMatch(/The tasks folder could not be read\./);
    fake.overrides.length = 0;
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Task number 3")).toBeTruthy();
  });

  it("loading shows a busy region", async () => {
    fake.request = () => new Promise<never>(() => {});
    render(
      <QueryClientProvider client={queryClient}>
        <BoardView />
      </QueryClientProvider>,
    );
    const busy = document.querySelector("[aria-busy='true']");
    expect(busy?.textContent).toMatch(/Loading Board…/);
  });

  it("filter field has a label", async () => {
    await show();
    expect(screen.getByRole("textbox", { name: "Filter tasks" })).toBeTruthy();
  });
});
