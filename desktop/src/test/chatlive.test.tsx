import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChanges } from "@/chat/changes";
import { ChatView } from "@/chat/ChatView";
import { usePicked } from "@/chat/pick";
import { buildCommands } from "@/lib/commands";
import { useApp } from "@/store";
import type { ChatItem } from "@/chat/types";
import { axeViolations } from "./a11y";
import { chatSetup, editNotes, fake, live, NOTES_HUNK, snapshot, sock, tool } from "./chatharness";

const openExternal = vi.hoisted(() => vi.fn());
vi.mock("@/lib/open", async (importOriginal) => ({ ...(await importOriginal<object>()), openExternal }));

beforeEach(() => {
  chatSetup();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(new Date("2026-12-02T19:08:22Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  openExternal.mockClear();
  usePicked.setState({ ids: {} });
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
    const row = document.querySelector(".chat-live") as HTMLElement;
    expect(row.textContent).toContain("12s");
    expect(row.textContent).toContain("Editing src/app.py…");
    act(() => {
      vi.advanceTimersByTime(53_000);
    });
    expect(row.textContent).toContain("1m 05s");
  });

  it("shows what the running subagent is", async () => {
    const running = tool("Agent", { detail: "intern: run echo", status: "running", input: { subagent_type: "intern", description: "Intern: run echo" } });
    const { ready } = mount([user(), running], { state: "running", connected: true });
    await ready;
    expect((document.querySelector(".chat-live") as HTMLElement).textContent).toContain("Waiting on Intern: run echo…");
  });

  it("reads Waiting for you in the waiting state and drops the timer", async () => {
    const { ready } = mount([user()], { state: "running", connected: true });
    await ready;
    expect(vi.getTimerCount()).toBe(1);
    live([{ seq: 2, type: "state", state: { state: "waiting" } }]);
    const row = document.querySelector(".chat-live") as HTMLElement;
    expect(row.textContent).toContain("Waiting for you");
    expect(row.textContent).not.toContain("Thinking…");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is gone at idle with no interval left", async () => {
    const { ready } = mount([user()], { state: "running", connected: true });
    await ready;
    expect(document.querySelector(".chat-live")).not.toBeNull();
    live([{ seq: 2, type: "state", state: { state: "idle" } }]);
    expect(document.querySelector(".chat-live")).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows the live hex while running and lets reduced motion switch the motion off", async () => {
    const { ready } = mount([user()], { state: "running", connected: true });
    await ready;
    expect(document.querySelector(".chat-live .chat-live-hex")).not.toBeNull();
    const styles = join(dirname(fileURLToPath(import.meta.url)), "..", "styles");
    const base = readFileSync(join(styles, "base.css"), "utf8");
    expect(base).toContain(':root[data-motion="reduce"] *');
    live([{ seq: 2, type: "state", state: { state: "waiting" } }]);
    expect(document.querySelector(".chat-live .chat-live-hex")).toBeNull();
  });
});

describe("agent switcher", () => {
  const fadeClock = () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2026-12-02T19:08:22Z"));
  };
  const fade = () => act(() => void vi.advanceTimersByTime(160));
  const agents = () => {
    const first = tool("Agent", { status: "running", input: { subagent_type: "intern", description: "Intern: run echo" } }, { id: "toolu_a1" });
    const second = tool("Agent", { status: "running", input: { subagent_type: "Explore", description: "find the logo", prompt: "Find the logo file" } }, { id: "toolu_a2", ts: "2026-12-02T19:08:12Z" });
    const done = tool("Agent", { status: "done", input: { subagent_type: "watcher", description: "Watcher: read log" } }, { id: "toolu_a3" });
    const child = tool("Bash", { detail: "echo nested", status: "running" }, { id: "toolu_c1", parent: "toolu_a2" });
    const said: ChatItem = { id: "a_sub", kind: "assistant", text: "Found the logo", parent: "toolu_a2" };
    const manager: ChatItem = { id: "a_mgr", kind: "assistant", text: "Manager is thinking" };
    return [user(), manager, first, second, done, child, said];
  };
  const tabs = () => within(screen.getByRole("tablist", { name: "Agents in this chat" })).getAllByRole("tab");
  const selected = () => tabs().findIndex((t) => t.getAttribute("aria-selected") === "true");
  const explorer = () => screen.getByRole("tab", { name: /Explore: find the logo/ });

  beforeEach(() => {
    usePicked.setState({ ids: {} });
  });

  it("shows no switcher without subagents", async () => {
    const { ready } = mount([user(), tool("Read")], { state: "running", connected: true });
    await ready;
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByRole("log").parentElement?.getAttribute("role")).toBeNull();
  });

  it("lists Manager first with Explorer after it, Manager selected", async () => {
    const { ready } = mount(agents(), { state: "running", connected: true });
    await ready;
    expect(tabs().map((t) => t.textContent)).toEqual(["MManager, working", "IRIntern: run echo, working", "EFExplore: find the logo, working", "WRWatcher: read log, done"]);
    expect(selected()).toBe(0);
    expect(screen.getByRole("tabpanel").contains(screen.getByRole("log"))).toBe(true);
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(tabs()[0].id);
  });

  it("fades and then shows only the picked thread with the manager's brief", async () => {
    fadeClock();
    const { ready } = mount(agents(), { state: "running", connected: true });
    await ready;
    expect(screen.getByText("Manager is thinking")).toBeTruthy();
    fireEvent.click(explorer());
    expect(document.querySelector(".chat-timeline-wrap")?.classList.contains("is-leaving")).toBe(true);
    expect(screen.getByText("Manager is thinking")).toBeTruthy();
    fade();
    expect(document.querySelector(".chat-timeline-wrap")?.classList.contains("is-leaving")).toBe(false);
    expect(screen.queryByText("Manager is thinking")).toBeNull();
    expect(screen.getByText("Found the logo")).toBeTruthy();
    const brief = document.querySelector(".chat-brief") as HTMLElement;
    expect(brief.textContent).toContain("Manager");
    expect(brief.textContent).toContain("Find the logo file");
    expect(explorer().getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(explorer().id);
    fireEvent.click(tabs()[0]);
    fade();
    expect(screen.getByText("Manager is thinking")).toBeTruthy();
    expect(screen.queryByText("Found the logo")).toBeNull();
  });

  it("swaps at once when motion is reduced", async () => {
    document.documentElement.dataset.motion = "reduce";
    try {
      const { ready } = mount(agents(), { state: "running", connected: true });
      await ready;
      fireEvent.click(explorer());
      expect(document.querySelector(".chat-timeline-wrap")?.classList.contains("is-leaving")).toBe(false);
      expect(screen.getByText("Found the logo")).toBeTruthy();
      expect(screen.queryByText("Manager is thinking")).toBeNull();
    } finally {
      delete document.documentElement.dataset.motion;
    }
  });

  it("moves the selection with the arrow keys, Home and End", async () => {
    const { ready } = mount(agents(), { state: "running", connected: true });
    await ready;
    const key = (k: string) => fireEvent.keyDown(document.activeElement ?? tabs()[0], { key: k });
    tabs()[0].focus();
    key("ArrowRight");
    expect(selected()).toBe(1);
    expect(document.activeElement).toBe(tabs()[1]);
    key("End");
    expect(selected()).toBe(3);
    key("ArrowRight");
    expect(selected()).toBe(0);
    key("ArrowLeft");
    expect(selected()).toBe(3);
    key("Home");
    expect(selected()).toBe(0);
    expect(tabs().map((t) => t.tabIndex)).toEqual([0, -1, -1, -1]);
  });

  it("says a subagent waits for approval and pulses its dot", async () => {
    const ask: ChatItem = { id: "r1", kind: "request", ts: "2026-12-02T19:08:20Z", request: { kind: "approval", rid: "r1", tool_use_id: "toolu_c1", tool: "Bash", state: "pending" } };
    const { ready } = mount([...agents(), ask], { state: "waiting", connected: true });
    await ready;
    const tab = explorer();
    expect(tab.textContent).toContain("waiting for approval");
    expect(tab.querySelector(".chat-tab-dot.hm-pulse")).not.toBeNull();
  });

  it("keeps a finished subagent as a done tab and drops its live row", async () => {
    usePicked.getState().pick("demo", "toolu_a3");
    const { ready } = mount(agents(), { state: "running", connected: true });
    await ready;
    expect(screen.getByRole("tab", { name: /Watcher: read log/ }).textContent).toContain("done");
    expect(document.querySelector(".chat-working")).toBeNull();
  });

  it("falls back to Manager when a snapshot no longer has the picked item", async () => {
    const { ready } = mount(agents(), { state: "running", connected: true });
    await ready;
    fireEvent.click(explorer());
    expect(selected()).toBe(2);
    act(() => {
      sock().deliver({ t: "snapshot", epoch: "e2", seq: 5, items: [user()], order: ["u1"], state: { state: "running", connected: true } });
      sock().deliver({ t: "synced" });
    });
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(usePicked.getState().ids.demo ?? null).toBeNull();
    expect(document.querySelector(".chat-brief")).toBeNull();
  });

  it("never asks the server for earlier items in a subagent thread", async () => {
    document.documentElement.dataset.motion = "reduce";
    try {
      const { ready } = mount(agents(), { state: "running", connected: true });
      await ready;
      fireEvent.click(explorer());
      const before = fake.posts.length;
      fireEvent.scroll(screen.getByRole("log"));
      expect(fake.posts.slice(before).filter((p) => p.path.endsWith("/earlier"))).toEqual([]);
    } finally {
      delete document.documentElement.dataset.motion;
    }
  });

  it("shows the agent output when it finished without writing text", async () => {
    document.documentElement.dataset.motion = "reduce";
    try {
      const agent = tool("Agent", { status: "done", output: "Subagent result text", input: { subagent_type: "Explore", description: "find the logo", prompt: "Look" } }, { id: "toolu_r1" });
      const { ready } = mount([user(), agent], { state: "idle", connected: false });
      await ready;
      fireEvent.click(explorer());
      expect(document.querySelector(".chat-result")?.textContent).toContain("Subagent result text");
    } finally {
      delete document.documentElement.dataset.motion;
    }
  });

  it("is selected by the picked store, so the thread follows an outside pick", async () => {
    document.documentElement.dataset.motion = "reduce";
    try {
      const { ready } = mount(agents(), { state: "running", connected: true });
      await ready;
      act(() => usePicked.getState().pick("demo", "toolu_a2"));
      expect(screen.getByText("Found the logo")).toBeTruthy();
    } finally {
      delete document.documentElement.dataset.motion;
    }
  });
});

describe("thread rows", () => {
  const entering = () => [...document.querySelectorAll(".chat-timeline > .is-entering")].map((el) => el.textContent);

  it("does not animate snapshot rows, animates a streamed new row and not prepended rows", async () => {
    const { ready } = mount([user("u2", "2026-12-02T19:08:10Z"), { id: "a1", kind: "assistant", text: "Loaded text" }], { state: "running", connected: true });
    await ready;
    expect(entering()).toEqual([]);
    live([{ seq: 2, type: "upsert", item: { id: "a2", kind: "assistant", text: "Streamed text" } }]);
    expect(entering()).toHaveLength(1);
    expect(entering()[0]).toContain("Streamed text");
    const before = fake.posts.length;
    vi.spyOn(fake, "request").mockImplementation(async (method: string, path: string, body?: unknown) => {
      if (method === "POST") fake.posts.push({ path, body });
      return { items: [{ id: "u1", kind: "user", text: "older", ts: "2026-12-02T19:00:00Z" }] } as never;
    });
    const log = screen.getByRole("log");
    await act(async () => {
      fireEvent.scroll(log);
    });
    expect(fake.posts.length).toBeGreaterThan(before);
    expect(screen.getByText("older")).toBeTruthy();
    expect(entering()).toHaveLength(1);
  });

  it("puts a divider between two days", async () => {
    const { ready } = mount([user("u1", "2026-11-20T10:00:00Z"), { id: "a1", kind: "assistant", text: "Old", ts: "2026-11-20T10:00:05Z" }, user("u2")], { state: "idle", connected: false });
    await ready;
    const seps = screen.getAllByRole("separator").map((s) => s.getAttribute("aria-label"));
    expect(seps).toHaveLength(2);
    expect(seps[0]).not.toMatch(/Today|Yesterday/);
    expect(seps[1]).toBe("Today");
  });

  it("shows the turn head once, after the user message, with the turn's model", async () => {
    const reply: ChatItem = { id: "a1", kind: "assistant", text: "Done", ts: "2026-12-02T19:08:20Z", model: "claude-haiku-5-5" };
    const { ready } = mount([user(), tool("Read"), reply, { id: "t1", kind: "turn", ts: "2026-12-02T19:08:21Z", meta: { duration_ms: 3000 } }], { state: "idle", connected: false, model: "claude-sonnet-5-5" });
    await ready;
    const heads = document.querySelectorAll(".chat-turn-head");
    expect(heads).toHaveLength(1);
    expect(heads[0].getAttribute("aria-hidden")).toBe("true");
    expect(heads[0].textContent).toContain("Manager");
    expect(heads[0].textContent).toContain("claude-haiku-5-5");
    expect(heads[0].nextElementSibling?.classList.contains("chat-tools")).toBe(true);
  });

  it("shows a PR card for gh pr create output and opens it", async () => {
    const pr = tool("Bash", {
      detail: "gh pr create",
      command: 'gh pr create --title "Add the thing" --base main --head feat',
      output: "https://github.com/acme/app/pull/12\n",
    });
    const { ready } = mount([user(), pr], { state: "idle", connected: false });
    await ready;
    const card = screen.getByRole("button", { name: /Open pull request #12 on GitHub/ });
    expect(card.textContent).toContain("Add the thing");
    expect(card.textContent).toContain("feat → main · #12");
    fireEvent.click(card);
    expect(openExternal).toHaveBeenCalledWith("https://github.com/acme/app/pull/12");
  });

  it("names only the base branch on a PR card without --head", async () => {
    const pr = tool("Bash", { detail: "gh pr create", command: 'gh pr create --title "X" --base main', output: "https://github.com/acme/app/pull/12\n" });
    const { ready } = mount([user(), pr], { state: "idle", connected: false });
    await ready;
    expect(screen.getByRole("button", { name: /Open pull request #12/ }).textContent).toContain("into main · #12");
  });

  it("jumps to the latest after scrolling up", async () => {
    const { ready } = mount([user(), { id: "a1", kind: "assistant", text: "Long" }], { state: "idle", connected: false });
    await ready;
    const log = screen.getByRole("log");
    Object.defineProperty(log, "scrollHeight", { value: 2000, configurable: true });
    Object.defineProperty(log, "clientHeight", { value: 400, configurable: true });
    log.scrollTop = 100;
    fireEvent.scroll(log);
    fireEvent.click(screen.getByRole("button", { name: /Jump to latest/ }));
    expect(log.scrollTop).toBe(2000);
    expect(screen.queryByRole("button", { name: /Jump to latest/ })).toBeNull();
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
    fireEvent.click(within(row).getByRole("button", { name: "Open in Review" }));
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
