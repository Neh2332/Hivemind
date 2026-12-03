import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { ApiClient, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { useToasts } from "@/lib/toast";
import { useApp } from "@/store";
import { BoardView } from "@/views/BoardView";
import { TaskDrawer } from "@/views/TaskDrawer";
import { axeViolations } from "./a11y";
import { FIXTURES } from "./fixtures";

let failWrites = false;

class FakeApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string): Promise<T> {
    const bare = path.split("?")[0];
    if (method !== "GET" && failWrites) throw new Error("server said no");
    for (const [re, value] of FIXTURES) if (re.test(bare)) return structuredClone(value) as T;
    if (method !== "GET") return { ok: true, message: "done" } as T;
    throw new Error(`no fixture for ${path}`);
  }
}

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  failWrites = false;
  useToasts.setState({ toasts: [] });
  setApi(new FakeApi());
  useApp.setState({ slug: "demo", view: "board", openTask: null });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });

async function showBoard() {
  render(
    <QueryClientProvider client={queryClient}>
      <BoardView />
      <Dialogs />
    </QueryClientProvider>,
  );
  await settle();
}

async function showDrawer() {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TaskDrawer id={1} onClose={() => useApp.getState().showTask(null)} />
      <Dialogs />
    </QueryClientProvider>,
  );
  await settle();
  return view;
}

describe("task drawer", () => {
  it("title is the task title", async () => {
    await showDrawer();
    const dialog = screen.getByRole("dialog", { name: "Task number 1" });
    expect(within(dialog).getByRole("heading", { level: 2, name: "Task number 1" })).toBeTruthy();
    expect(dialog.getAttribute("aria-modal")).toBe("true");
  });

  it("drawer traps focus and returns it", async () => {
    const user = userEvent.setup();
    await showBoard();
    const opener = screen.getByRole("button", { name: /^#1 / });
    opener.focus();
    await user.keyboard("{Enter}");
    await settle();
    const dialog = screen.getByRole("dialog", { name: "Task number 1" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    const close = within(dialog).getByRole("button", { name: "Close" });
    close.focus();
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.keyboard("{Tab}");
    expect(document.activeElement).toBe(close);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("status shows a symbol and a word", async () => {
    await showDrawer();
    const status = screen.getByRole("dialog").querySelector(".hv-status");
    expect(status?.textContent).toBe("◆ In review");
  });

  it("task drawer tabs are a tablist with arrow keys", async () => {
    const user = userEvent.setup();
    await showDrawer();
    const list = screen.getByRole("tablist", { name: "Task sections" });
    const tabs = within(list).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Details", "Plan", "Conversation4", "Log2", "Activity1", "Messages1", "File"]);
    const details = tabs[0];
    expect(details.getAttribute("aria-selected")).toBe("true");
    expect(tabs.filter((t) => t.tabIndex === 0)).toEqual([details]);
    const panel = screen.getByRole("tabpanel");
    expect(details.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.getAttribute("aria-labelledby")).toBe(details.id);
    details.focus();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(tabs[1]);
    expect(tabs[1].getAttribute("aria-selected")).toBe("true");
    expect(within(screen.getByRole("tabpanel")).getByText("do it")).toBeTruthy();
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(tabs[6]);
    expect(screen.getByRole("tabpanel").textContent).toMatch(/0001-x\.md/);
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(details);
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(tabs[6]);
    await user.click(tabs[3]);
    expect(tabs[3].getAttribute("aria-selected")).toBe("true");
    expect(details.getAttribute("aria-selected")).toBe("false");
  });

  it("task drawer tabs use the compact SegmentedControl and hide zero counts", async () => {
    await showDrawer();
    const list = screen.getByRole("tablist", { name: "Task sections" });
    expect(list.className).toContain("hm-seg hm-seg--compact");
    const tabs = within(list).getAllByRole("tab");
    expect(tabs[2].querySelector(".hm-seg-count")?.textContent).toBe("4");
    expect(tabs[0].querySelector(".hm-seg-count")).toBeNull();
  });

  it("a failed approve names the task", async () => {
    const user = userEvent.setup();
    await showDrawer();
    failWrites = true;
    await user.click(screen.getByRole("button", { name: "Approve" }));
    const dialog = await screen.findByRole("dialog", { name: "Approve task #1?" });
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    await settle();
    expect(useToasts.getState().toasts.map((t) => [t.kind, t.title])).toEqual([["error", "Couldn't approve task #1"]]);
  });

  it("a failed move or note names what failed", async () => {
    const user = userEvent.setup();
    await showDrawer();
    failWrites = true;
    await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "backlog");
    await settle();
    await user.click(screen.getByRole("button", { name: "Note" }));
    await user.type(await screen.findByRole("textbox", { name: /^Note/ }), "hello");
    await user.click(screen.getByRole("button", { name: "Add note" }));
    await settle();
    expect(useToasts.getState().toasts.map((t) => t.title)).toEqual(["Couldn't move task #1", "Couldn't save the note"]);
  });

  it("the status select has a label", async () => {
    await showDrawer();
    expect(screen.getByRole("combobox", { name: "Status" })).toBeTruthy();
  });

  it("task drawer has no axe violations", async () => {
    const { container } = await showDrawer();
    expect(await axeViolations(container)).toEqual([]);
  });
});
