import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChanges } from "@/chat/changes";
import { ChatView } from "@/chat/ChatView";
import { buildCommands } from "@/lib/commands";
import { useApp } from "@/store";
import type { ChatItem } from "@/chat/types";
import { axeViolations } from "./a11y";
import { chatSetup, editNotes, live, NOTES_HUNK, snapshot, tool } from "./chatharness";

beforeEach(() => {
  chatSetup();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(new Date("2026-12-02T19:08:22Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const user = (id = "u1", ts = "2026-12-02T19:08:10Z"): ChatItem => ({ id, kind: "user", text: "go", ts });

const mount = (items: ChatItem[], state = {}) => {
  const view = render(<ChatView slug="demo" visible />);
  return { view, ready: snapshot(items, state) };
};

const todo = (content: string, status: string, activeForm = `${content}ing`) => ({ content, status, activeForm });

const todoWrite = (todos: unknown[]) => tool("TodoWrite", { input: { todos } });

describe("working row", () => {
  it("shows the elapsed time and the running tool while Claude works", async () => {
    const running = tool("Edit", { detail: "src/app.py", status: "running" });
    const { ready } = mount([user(), running], { state: "running", connected: true });
    await ready;
    const row = document.querySelector(".chat-working") as HTMLElement;
    expect(row.textContent).toContain("Working…");
    expect(row.textContent).toContain("12s");
    expect(row.textContent).toContain("Edit src/app.py");
    act(() => {
      vi.advanceTimersByTime(53_000);
    });
    expect(row.textContent).toContain("1m 05s");
  });

  it("shows the progress of the running subagent", async () => {
    const running = tool("Agent", { detail: "intern: run echo", status: "running", progress: "Running echo (Bash)" });
    const { ready } = mount([user(), running], { state: "running", connected: true });
    await ready;
    expect((document.querySelector(".chat-working") as HTMLElement).textContent).toContain("Agent intern: run echo · Running echo (Bash)");
  });

  it("reads Waiting for you in the waiting state and drops the timer", async () => {
    const { ready } = mount([user()], { state: "running", connected: true });
    await ready;
    expect(vi.getTimerCount()).toBe(1);
    live([{ seq: 2, type: "state", state: { state: "waiting" } }]);
    const row = document.querySelector(".chat-working") as HTMLElement;
    expect(row.textContent).toContain("Waiting for you");
    expect(row.textContent).not.toContain("Working…");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is gone at idle with no interval left", async () => {
    const { ready } = mount([user()], { state: "running", connected: true });
    await ready;
    expect(document.querySelector(".chat-working")).not.toBeNull();
    live([{ seq: 2, type: "state", state: { state: "idle" } }]);
    expect(document.querySelector(".chat-working")).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("pulses only through the class that reduced motion switches off", async () => {
    const { ready } = mount([user()], { state: "running", connected: true });
    await ready;
    expect(document.querySelector(".chat-working .hm-pulse")).not.toBeNull();
    const styles = join(dirname(fileURLToPath(import.meta.url)), "..", "styles");
    const midnight = readFileSync(join(styles, "midnight.css"), "utf8");
    const base = readFileSync(join(styles, "base.css"), "utf8");
    expect(midnight).toMatch(/prefers-reduced-motion: reduce\)\s*{\s*:root\[data-design="midnight"\] \.hm-pulse\s*{\s*animation: none/);
    expect(base).toContain(':root[data-motion="reduce"] *');
    live([{ seq: 2, type: "state", state: { state: "waiting" } }]);
    expect(document.querySelector(".chat-working .hm-pulse")).toBeNull();
  });
});

describe("agents strip", () => {
  const scrolled: Element[] = [];
  const agents = () => {
    const first = tool("Agent", { status: "running", input: { subagent_type: "intern", description: "Intern: run echo" } }, { id: "toolu_a1" });
    const second = tool("Agent", { status: "running", input: { subagent_type: "Explore", description: "find the logo" } }, { id: "toolu_a2", ts: "2026-12-02T19:08:12Z" });
    const done = tool("Agent", { status: "done", input: { subagent_type: "watcher", description: "Watcher: read log" } }, { id: "toolu_a3" });
    const child = tool("Bash", { detail: "echo nested", status: "running" }, { parent: "toolu_a2" });
    return [user(), first, second, done, child];
  };

  beforeEach(() => {
    scrolled.length = 0;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
  });

  afterEach(() => {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it("lists running subagents by their input names with the elapsed time", async () => {
    const { ready } = mount(agents(), { state: "running", connected: true });
    await ready;
    const strip = screen.getByRole("group", { name: "Running subagents" });
    const buttons = within(strip).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["●Intern: run echo, running 5s", "●Explore: find the logo, running 10s"]);
  });

  it("scrolls to the subagent's row and opens its group on click", async () => {
    const { ready } = mount(agents(), { state: "running", connected: true });
    await ready;
    expect(screen.queryByText("echo nested")).toBeNull();
    fireEvent.click(within(screen.getByRole("group", { name: "Running subagents" })).getByRole("button", { name: /Explore: find the logo/ }));
    const row = document.querySelector('[data-chat-item="toolu_a2"]')!;
    expect(row).not.toBeNull();
    expect(scrolled).toContain(row);
    expect(screen.getByText("echo nested")).toBeTruthy();
  });

  it("is hidden on an idle chat even when a loaded tool still says running", async () => {
    const { ready } = mount(agents(), { state: "idle", connected: false });
    await ready;
    expect(screen.queryByRole("group", { name: "Running subagents" })).toBeNull();
  });

  it("is hidden when no subagent runs", async () => {
    const items = agents().map((i) => (i.tool?.status === "running" ? { ...i, tool: { ...i.tool, status: "done" as const } } : i));
    const { ready } = mount(items, { state: "running", connected: true });
    await ready;
    expect(screen.queryByRole("group", { name: "Running subagents" })).toBeNull();
  });
});

describe("checklist", () => {
  const seven = () => [
    todo("Read the plan", "completed"),
    todo("Write the rows", "completed"),
    todo("Write the tests", "completed"),
    todo("Run the checks", "in_progress", "Running the checks"),
    todo("Take screenshots", "pending"),
    todo("Review", "pending"),
    todo("Report", "pending"),
  ];

  it("shows the TodoWrite todos with words, collapsed to a count", async () => {
    const { ready } = mount([user(), todoWrite(seven())], { state: "running", connected: true });
    await ready;
    const toggle = screen.getByRole("button", { name: /Tasks: 3 of 7 done/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("Running the checks");
    expect(screen.queryByText(/Write the rows/)).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/Write the rows/).textContent).toContain("(Done)");
    expect(screen.getByText(/Running the checks/, { selector: ".hm-step-text" }).textContent).toContain("(In progress)");
    expect(screen.getByText(/Report/, { selector: ".hm-step-text" }).textContent).toContain("(To do)");
  });

  it("toggles by keyboard", async () => {
    const ku = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { ready } = mount([user(), todoWrite(seven())], { state: "running", connected: true });
    await ready;
    const toggle = screen.getByRole("button", { name: /Tasks: 3 of 7 done/ });
    toggle.focus();
    await ku.keyboard("{Enter}");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await ku.keyboard(" ");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("uses the latest TodoWrite", async () => {
    const { ready } = mount([user(), todoWrite(seven()), todoWrite([todo("One", "completed"), todo("Two", "pending")])], { state: "running", connected: true });
    await ready;
    expect(screen.getByRole("button", { name: /Tasks: 1 of 2 done/ })).toBeTruthy();
  });

  it("is hidden with no todos, and when every todo is done and the turn has ended", async () => {
    const done = [todo("One", "completed"), todo("Two", "completed")];
    const first = mount([user(), tool("Read")]);
    await first.ready;
    expect(screen.queryByRole("button", { name: /Tasks:/ })).toBeNull();
    cleanup();
    chatSetup();
    const second = mount([user(), todoWrite(done)], { state: "running", connected: true });
    await second.ready;
    expect(screen.getByRole("button", { name: /Tasks: 2 of 2 done/ })).toBeTruthy();
    live([{ seq: 2, type: "state", state: { state: "idle" } }]);
    expect(screen.queryByRole("button", { name: /Tasks:/ })).toBeNull();
  });
});

describe("changes panel", () => {
  const second = () => editNotes({ hunks: [{ old_start: 4, old_lines: 1, new_start: 4, new_lines: 2, lines: [" delta", "+epsilon"] }] });
  const other = () => tool("Edit", { path: "src/app.py", detail: "src/app.py", hunks: [{ old_start: 1, old_lines: 1, new_start: 1, new_lines: 1, lines: ["-a = 1", "+a = 2"] }] });
  const chat = (): ChatItem[] => [user("u1"), editNotes(), second(), other(), user("u2", "2026-12-02T19:09:00Z"), tool("Edit", { path: "last.txt", detail: "last.txt", hunks: [NOTES_HUNK] })];
  const open = () => act(() => useChanges.getState().setOpen("demo", true));
  const panel = () => screen.getByRole("complementary", { name: /Changes/ });

  it("is closed until toggled", async () => {
    const { ready } = mount(chat());
    await ready;
    expect(screen.queryByRole("complementary", { name: /Changes/ })).toBeNull();
    open();
    expect(panel()).toBeTruthy();
    act(() => useChanges.getState().toggle("demo"));
    expect(screen.queryByRole("complementary", { name: /Changes/ })).toBeNull();
  });

  it("groups two edits of one file and sums the stat", async () => {
    const { ready } = mount(chat());
    await ready;
    open();
    fireEvent.click(within(panel()).getByRole("radio", { name: "Whole chat" }));
    const file = within(panel()).getByRole("region", { name: "Changes to notes.txt" });
    expect(within(file).getAllByRole("region", { name: /^Changes @@/ })).toHaveLength(2);
    expect(file.textContent).toContain("+2");
    expect(file.textContent).toContain("-0");
    expect(within(panel()).getAllByRole("region", { name: /^Changes to / }).map((r) => r.getAttribute("aria-label"))).toEqual(["Changes to last.txt", "Changes to src/app.py", "Changes to notes.txt"]);
  });

  it("switches between Last turn and Whole chat", async () => {
    const { ready } = mount(chat());
    await ready;
    open();
    const group = within(panel()).getByRole("radiogroup", { name: "Show changes from" });
    expect(within(group).getByRole("radio", { name: "Last turn" }).getAttribute("aria-checked")).toBe("true");
    expect(within(panel()).getAllByRole("region", { name: /^Changes to / }).map((r) => r.getAttribute("aria-label"))).toEqual(["Changes to last.txt"]);
    fireEvent.click(within(group).getByRole("radio", { name: "Whole chat" }));
    expect(within(panel()).getAllByRole("region", { name: /^Changes to / })).toHaveLength(3);
  });

  it("opens at the file of a diff row in the timeline", async () => {
    const { ready } = mount(chat());
    await ready;
    const row = screen.getAllByRole("region", { name: "Changes to notes.txt" })[0];
    fireEvent.click(within(row).getByRole("button", { name: "notes.txt" }));
    const file = within(panel()).getByRole("region", { name: "Changes to notes.txt" });
    expect(within(panel()).getByRole("radio", { name: "Whole chat" }).getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(file);
  });

  it("has a palette command that opens it", () => {
    useApp.setState({ slug: "demo" });
    const cmd = buildCommands().find((c) => c.id === "claude.changes")!;
    expect(cmd.title).toBe("Show Claude's changes");
    void cmd.run();
    expect(useChanges.getState().open.demo).toBe(true);
  });

  it("shows the empty state when Claude changed nothing", async () => {
    const { ready } = mount([user(), tool("Read")]);
    await ready;
    open();
    expect(within(panel()).getByText("Claude hasn't changed any files in this chat.")).toBeTruthy();
  });

  it("reads items outside the rendered rows", async () => {
    const { ready } = mount(chat());
    await ready;
    open();
    live([{ seq: 2, type: "upsert", item: tool("Write", { path: "later.txt", detail: "later.txt", created: true, input: { content: "hi\n" } }) }]);
    expect(within(panel()).getByRole("region", { name: "Changes to later.txt" })).toBeTruthy();
  });

  it("opens as a drawer in a narrow container and returns focus to its opener", async () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("chat-shell") ? 500 : 0;
    });
    render(
      <>
        <button type="button" onClick={() => useChanges.getState().toggle("demo")}>
          Changes toggle
        </button>
        <ChatView slug="demo" visible />
      </>,
    );
    await snapshot(chat());
    const opener = screen.getByRole("button", { name: "Changes toggle" });
    opener.focus();
    fireEvent.click(opener);
    const drawer = screen.getByRole("dialog", { name: "Changes" });
    expect(within(drawer).getByRole("radiogroup", { name: "Show changes from" })).toBeTruthy();
    expect(screen.queryByRole("separator", { name: /Resize the changes panel/ })).toBeNull();
    fireEvent.click(within(drawer).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
    width.mockRestore();
  });

  it("is a resizable split beside the chat when wide", async () => {
    const { ready } = mount(chat());
    await ready;
    open();
    const sep = screen.getByRole("separator", { name: /Resize the changes panel/ });
    expect(sep.getAttribute("aria-valuemin")).toBe("280");
    expect(sep.getAttribute("aria-valuenow")).toBe("420");
    fireEvent.keyDown(sep, { key: "ArrowLeft" });
    expect(sep.getAttribute("aria-valuenow")).toBe("436");
  });
});

describe("axe", () => {
  it("has no violations with the live rows and the panel", async () => {
    const agent = tool("Agent", { status: "running", input: { subagent_type: "intern", description: "Intern: run echo" } }, { id: "toolu_a1" });
    const { view, ready } = mount(
      [user(), todoWrite([todo("One", "completed"), todo("Two", "in_progress", "Doing two")]), editNotes(), agent],
      { state: "running", connected: true },
    );
    await ready;
    act(() => useChanges.getState().setOpen("demo", true));
    fireEvent.click(screen.getByRole("button", { name: /Tasks:/ }));
    expect(await axeViolations(view.container)).toEqual([]);
    live([{ seq: 2, type: "state", state: { state: "waiting" } }]);
    expect(await axeViolations(view.container)).toEqual([]);
  });
});
