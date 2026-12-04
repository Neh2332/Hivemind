import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatView } from "@/chat/ChatView";
import { useChanges } from "@/chat/changes";
import { toDiffLines } from "@/chat/derive";
import type { ChatItem } from "@/chat/types";
import { useFilesNav } from "@/lib/filesNav";
import { axeViolations } from "./a11y";
import { chatSetup, editNotes, fake, live, pytestRun, snapshot, tool } from "./chatharness";

beforeEach(chatSetup);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const user = (id = "u1"): ChatItem => ({ id, kind: "user", text: "go", ts: "2026-12-02T19:08:10Z" });
const turn = (id = "t1", meta: ChatItem["meta"] = { duration_ms: 65_000, input_tokens: 1200, output_tokens: 340, cost_usd: 0.0312 }): ChatItem => ({ id, kind: "turn", meta });

const show = (items: ChatItem[], state = {}, root?: string) => {
  const view = render(<ChatView slug="demo" visible root={root} />);
  return { view, ready: snapshot(items, state) };
};

const group = (n: number) => screen.getByRole("button", { name: new RegExp(`Used ${n} tools?`) });

describe("tool group", () => {
  it("is collapsed by default and toggles by click and keyboard", async () => {
    const ku = userEvent.setup();
    const read = tool("Read", { detail: "README.md", input: { file_path: "README.md" }, output: "# Demo" });
    const { ready } = show([user(), read, tool("Grep", { detail: "todo" }), tool("Bash", { detail: "ls" })]);
    await ready;
    const toggle = group(3);
    expect(toggle.textContent).toContain("Used 3 tools");
    expect(toggle.textContent).toContain("Read · Grep · Bash");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBeTruthy();
    expect(screen.queryByText("README.md")).toBeNull();
    await ku.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("README.md")).toBeTruthy();
    toggle.focus();
    await ku.keyboard("{Enter}");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await ku.keyboard(" ");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it("groups consecutive tools of a turn and splits groups at assistant text", async () => {
    const { ready } = show([user(), tool("Read"), tool("Read"), { id: "a1", kind: "assistant", text: "Looking." }, tool("Bash", { detail: "ls" })]);
    await ready;
    expect(group(2)).toBeTruthy();
    expect(group(1)).toBeTruthy();
  });

  it("opens on its own for a failed tool and counts the error", async () => {
    const { ready } = show([user(), tool("Read"), tool("Bash", { detail: "boom", status: "error" })]);
    await ready;
    const toggle = group(2);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toContain("1 error");
    expect(screen.getByText("boom")).toBeTruthy();
  });

  it("opens on its own for a running tool and shows a pulsing dot", async () => {
    const { ready } = show([user(), tool("Bash", { detail: "sleep 5", status: "running" })]);
    await ready;
    expect(group(1).getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector(".chat-tool-dot.hm-pulse")).not.toBeNull();
    expect(group(1).textContent).toContain("Running");
  });

  it("stays open when the run ends", async () => {
    const running = tool("Bash", { detail: "sleep 5", status: "running" });
    const { ready } = show([user(), running]);
    await ready;
    expect(group(1).getAttribute("aria-expanded")).toBe("true");
    live([{ seq: 2, type: "upsert", item: { ...running, tool: { ...running.tool!, name: "Bash", status: "done" } } }]);
    expect(group(1).getAttribute("aria-expanded")).toBe("true");
  });

  it("names the worst status in the header for denied and interrupted", async () => {
    for (const status of ["denied", "interrupted"] as const) {
      chatSetup();
      const { ready } = show([user(), tool("Read"), tool("Bash", { status })]);
      await ready;
      const word = { denied: "Denied", interrupted: "Interrupted" }[status];
      expect(screen.getByRole("button", { name: new RegExp(`Used 2 tools.*${word}`) })).toBeTruthy();
      cleanup();
    }
  });

  it("shows a word and a symbol for every status", async () => {
    const statuses = ["running", "done", "error", "denied", "interrupted"] as const;
    const { ready } = show(statuses.map((status) => tool("Bash", { detail: status, status })));
    await ready;
    const words = { running: ["●", "Running"], done: ["✓", "Done"], error: ["✗", "Failed"], denied: ["⊘", "Denied"], interrupted: ["■", "Interrupted"] };
    const log = screen.getByRole("log");
    for (const [symbol, word] of Object.values(words)) expect(log.textContent, word).toContain(`${symbol} ${word}`);
  });

  it("expands a tool row to its input and output", async () => {
    const { ready } = show([tool("Read", { detail: "README.md", input: { file_path: "README.md" }, output: "# Demo project" })]);
    await ready;
    fireEvent.click(group(1));
    const head = screen.getByRole("button", { name: /Read README\.md/ });
    expect(head.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(head);
    expect(screen.getByText(/"file_path": "README.md"/)).toBeTruthy();
    expect(screen.getByText(/# Demo project/)).toBeTruthy();
  });

  it("shows a Read row's path relative to the workspace root", async () => {
    const read = tool("Read", { detail: "C:\\work\\demo\\src\\app.py", input: { file_path: "C:\\work\\demo\\src\\app.py" } });
    const { ready } = show([user(), read], {}, "C:\\work\\demo");
    await ready;
    fireEvent.click(group(1));
    expect(screen.getByRole("button", { name: /Read src\/app\.py/ })).toBeTruthy();
    expect(screen.getByRole("log").textContent).not.toContain("C:/work/demo");
  });

  it("shows a subagent's progress on its row", async () => {
    const agent = tool("Agent", { detail: "intern: run echo", status: "running", progress: "Running echo (Bash)", input: { subagent_type: "intern", description: "run echo" } });
    const { ready } = show([user(), agent]);
    await ready;
    expect(screen.getByText("Running echo (Bash)", { selector: ".chat-tool-progress" })).toBeTruthy();
  });

  it("keeps nested subagent calls hidden until their group is opened", async () => {
    const agent = tool("Agent", { detail: "Intern: run echo", input: { subagent_type: "intern", description: "Intern: run echo" } }, { id: "toolu_agent" });
    const child = tool("Bash", { detail: "echo ask-rule-sub", output: "ask-rule-sub" }, { parent: "toolu_agent" });
    const { ready } = show([user(), agent, child]);
    await ready;
    fireEvent.click(group(1));
    expect(screen.queryByText("echo ask-rule-sub")).toBeNull();
    const nested = screen.getByRole("button", { name: /1 nested tool call/ });
    expect(nested.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(nested);
    expect(screen.getByText("echo ask-rule-sub")).toBeTruthy();
  });
});

describe("hunk lines", () => {
  it("numbers context, added and removed lines from the hunk header and skips the no-newline marker", () => {
    const lines = toDiffLines({ old_start: 3, old_lines: 3, new_start: 3, new_lines: 3, lines: [" keep", "-old", "+new", "\\ No newline at end of file", " tail"] });
    expect(lines).toEqual([
      { kind: "ctx", text: "keep", a: 3, b: 3 },
      { kind: "del", text: "old", a: 4 },
      { kind: "add", text: "new", b: 4 },
      { kind: "ctx", text: "tail", a: 5, b: 5 },
    ]);
  });

  it("keeps a blank context line at the end of a hunk", () => {
    const lines = toDiffLines({ old_start: 1, old_lines: 2, new_start: 1, new_lines: 2, lines: ["+a", "-b", " "] });
    expect(lines.at(-1)).toEqual({ kind: "ctx", text: "", a: 2, b: 2 });
  });
});

describe("diff rows and test cards", () => {
  it("shows the hunks read-only with the file, stat and no accept or reject", async () => {
    const { ready } = show([user(), editNotes()]);
    await ready;
    const diff = screen.getByRole("region", { name: "Changes to notes.txt" });
    expect(within(diff).getByText("gamma")).toBeTruthy();
    expect(within(diff).getByRole("region", { name: "Changes @@ -1,2 +1,3 @@" })).toBeTruthy();
    expect(within(diff).getByText("+1")).toBeTruthy();
    expect(within(diff).getByText("−0")).toBeTruthy();
    expect(within(diff).queryByRole("button", { name: /Accept|Reject/ })).toBeNull();
    expect(within(diff).getByText("added")).toBeTruthy();
  });

  it("opens the review from Open in Review", async () => {
    const { ready } = show([user(), editNotes()]);
    await ready;
    expect(useChanges.getState().open.demo).toBeFalsy();
    fireEvent.click(screen.getByRole("button", { name: "Open in Review" }));
    expect(useChanges.getState().open.demo).toBe(true);
  });

  it("shows 12 lines of a long diff, then all of them on request", async () => {
    const lines = Array.from({ length: 40 }, (_, i) => `+line ${i}`);
    const big = editNotes({ hunks: [{ old_start: 1, old_lines: 0, new_start: 1, new_lines: 40, lines }] });
    const { ready } = show([user(), big]);
    await ready;
    expect(screen.getByText("line 11")).toBeTruthy();
    expect(screen.queryByText("line 12")).toBeNull();
    const more = screen.getByRole("button", { name: "Show all 40 lines" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(more);
    expect(screen.getByText("line 39")).toBeTruthy();
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(more.textContent).toBe("Show fewer lines");
  });

  it("has no Show all button for a short diff", async () => {
    const { ready } = show([user(), editNotes()]);
    await ready;
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
  });

  it("builds a created file's diff from the written content", async () => {
    const created = tool("Write", { detail: "new.txt", path: "new.txt", created: true, input: { file_path: "new.txt", content: "one\ntwo\n" } });
    const { ready } = show([user(), created]);
    await ready;
    const diff = screen.getByRole("region", { name: "Changes to new.txt" });
    expect(within(diff).getByText("Created")).toBeTruthy();
    expect(within(diff).getByText("two")).toBeTruthy();
    expect(within(diff).getByText("+2")).toBeTruthy();
  });

  it("keeps a created file that was too large to store as a change and says so", async () => {
    const big = tool("Write", { detail: "big.txt", path: "big.txt", created: true, hunks: [], input: '{"file_path":"big.txt","content":"xxxx' });
    const { ready } = show([user(), big, turn()]);
    await ready;
    const diff = screen.getByRole("region", { name: "Changes to big.txt" });
    expect(within(diff).getByText("Created")).toBeTruthy();
    expect(within(diff).getByText("Created, too large to show")).toBeTruthy();
    expect(screen.getByRole("log").textContent).toContain("in 1 file");
  });

  it("counts a subagent's edit in the turn stat and shows its diff", async () => {
    const agent = tool("Agent", { detail: "intern: edit notes", input: { subagent_type: "intern", description: "edit notes" } }, { id: "toolu_agent" });
    const child = editNotes();
    child.parent = "toolu_agent";
    const { ready } = show([user(), agent, child, turn()]);
    await ready;
    expect(screen.getByRole("region", { name: "Changes to notes.txt" })).toBeTruthy();
    expect(screen.getByRole("log").textContent).toContain("+1 -0 in 1 file");
  });

  it("opens the file in Files, relative to the workspace root", async () => {
    const abs = editNotes({ path: "C:\\work\\demo\\sub\\notes.txt", detail: "C:\\work\\demo\\sub\\notes.txt" });
    const { ready } = show([user(), abs], {}, "C:\\work\\demo");
    await ready;
    fireEvent.click(screen.getByRole("button", { name: "Open sub/notes.txt in Files" }));
    expect(useFilesNav.getState().path).toBe("sub/notes.txt");
  });

  it("shows pass and fail counts, the failing test and a file link", async () => {
    const { ready } = show([user(), pytestRun()]);
    await ready;
    const card = screen.getByRole("region", { name: "Test results" });
    expect(within(card).getByText("Failed")).toBeTruthy();
    expect(card.textContent).toContain("1 passed, 1 failed, 0 skipped");
    expect(within(card).getByText("pytest")).toBeTruthy();
    expect(within(card).getByText("test_demo.py::test_two")).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "test_demo.py:7" }));
    expect(useFilesNav.getState()).toMatchObject({ path: "test_demo.py", line: 7 });
  });

  it("shows Passed for a clean run", async () => {
    const clean = tool("Bash", { test: { framework: "pytest", passed: 3, failed: 0, skipped: 1, errors: 0, line: "3 passed", failures: [] } });
    const { ready } = show([user(), clean]);
    await ready;
    expect(within(screen.getByRole("region", { name: "Test results" })).getByText("Passed")).toBeTruthy();
    expect(screen.getByText("3 passed, 0 failed, 1 skipped")).toBeTruthy();
  });
});

describe("turn meta, notices, reasoning", () => {
  it("shows duration, tokens, cost and the diff stat of the turn", async () => {
    const { ready } = show([user(), editNotes(), { id: "a1", kind: "assistant", text: "Done", model: "claude-sonnet-5-5" }, turn()]);
    await ready;
    const text = screen.getByRole("log").textContent ?? "";
    expect(text).toContain("1m 05s · 1.2k in, 340 out · $0.03 · +1 -0 in 1 file");
    expect(text).not.toContain("Answered by");
  });

  it("marks only the latest turn meta as is-latest", async () => {
    const { ready } = show([user("u1"), { id: "a1", kind: "assistant", text: "One" }, turn("t1"), user("u2"), { id: "a2", kind: "assistant", text: "Two" }, turn("t2")]);
    await ready;
    const metas = [...document.querySelectorAll(".chat-turn")];
    expect(metas).toHaveLength(2);
    expect(metas[0].classList.contains("is-latest")).toBe(false);
    expect(metas[1].classList.contains("is-latest")).toBe(true);
  });

  it("says Answered by only when the answering model differs from the selected one", async () => {
    const items: ChatItem[] = [user(), { id: "a1", kind: "assistant", text: "Done", model: "claude-haiku-5-5" }, turn()];
    const first = show(items, { model: "claude-sonnet-5-5" });
    await first.ready;
    expect(screen.getByRole("log").textContent).toContain("Answered by claude-haiku-5-5");
    cleanup();
    chatSetup();
    const second = show(items, { model: "claude-haiku-5-5" });
    await second.ready;
    expect(screen.getByRole("log").textContent).not.toContain("Answered by");
  });

  it("renders every notice level with its word", async () => {
    const { ready } = show([
      { id: "n1", kind: "notice", level: "info", text: "Conversation compacted" },
      { id: "n2", kind: "notice", level: "warn", text: "Rate limited" },
      { id: "n3", kind: "notice", level: "error", text: "Spend limit reached" },
    ]);
    await ready;
    for (const word of ["Notice:", "Warning:", "Error:"]) expect(screen.getByText(word)).toBeTruthy();
  });

  it("folds reasoning behind a Thinking toggle", async () => {
    const { ready } = show([user(), { id: "r1", kind: "reasoning", text: "Let me look at the repo" }]);
    await ready;
    const toggle = screen.getByRole("button", { name: /Thinking/ });
    expect(screen.queryByText("Let me look at the repo")).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText("Let me look at the repo")).toBeTruthy();
  });
});

describe("live status", () => {
  const live = () => document.querySelector(".chat-live") as HTMLElement | null;

  it("names the running Edit and its file", async () => {
    const { ready } = show([user(), tool("Edit", { detail: "src/app.ts", path: "src/app.ts", status: "running" })], { state: "running" });
    await ready;
    expect(live()?.textContent).toContain("Editing src/app.ts…");
  });

  it("reads Thinking without a tool and shows the elapsed time and the interrupt hint", async () => {
    const { ready } = show([user()], { state: "running" });
    await ready;
    expect(live()?.textContent).toContain("Thinking…");
    expect(live()?.querySelector(".chat-live-time")?.textContent).toBeTruthy();
    expect(live()?.textContent).toContain("esc to interrupt");
    expect(live()?.querySelector(".hm-hex")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("says Waiting for you without the shimmer text or the interrupt hint", async () => {
    const { ready } = show([user()], { state: "waiting" });
    await ready;
    expect(live()?.classList.contains("is-waiting")).toBe(true);
    expect(live()?.textContent).toContain("Waiting for you");
    expect(live()?.querySelector(".chat-live-text")).toBeNull();
    expect(live()?.textContent).not.toContain("esc to interrupt");
  });

  it("shows no live row when stopped", async () => {
    const { ready } = show([user()], { state: "idle" });
    await ready;
    expect(live()).toBeNull();
  });
});

describe("billing banner", () => {
  it("renders extra usage as a status with a warning word", async () => {
    const { ready } = show([], { billing: { kind: "extra_usage", text: "This turn used extra usage." } });
    await ready;
    const banner = screen.getByText("Warning:").closest(".chat-banner")!;
    expect(banner.getAttribute("role")).toBe("status");
    expect(banner.textContent).toContain("This turn used extra usage.");
  });

  it("renders a spend limit as an alert, posts the dismiss and returns focus to the composer", async () => {
    const { ready } = show([], { billing: { kind: "spend_limit", text: "Spend limit reached." } });
    await ready;
    const banner = screen.getByText("Error:").closest(".chat-banner") as HTMLElement;
    expect(banner.getAttribute("role")).toBe("alert");
    await act(async () => {
      fireEvent.click(within(banner).getByRole("button", { name: "Dismiss" }));
    });
    expect(fake.posts.at(-1)?.path).toBe("/api/ws/demo/chat/billing-dismiss");
    expect(document.activeElement).toBe(screen.getByLabelText("Message to Claude"));
  });
});

describe("axe", () => {
  it("has no violations with a full set of rows", async () => {
    const agent = tool("Agent", { input: { subagent_type: "intern", description: "Intern: run echo" } }, { id: "toolu_a" });
    const child = tool("Bash", { detail: "echo hi" }, { parent: "toolu_a" });
    const { view, ready } = show(
      [
        user(),
        editNotes(),
        pytestRun(),
        agent,
        child,
        tool("Read", { status: "error" }),
        { id: "r1", kind: "reasoning", text: "thinking" },
        { id: "n1", kind: "notice", level: "warn", text: "Careful" },
        { id: "a1", kind: "assistant", text: "Done" },
        turn(),
      ],
      { billing: { kind: "extra_usage", text: "Extra usage." } },
    );
    await ready;
    for (const b of screen.getAllByRole("button", { name: /tool calls?/ })) fireEvent.click(b);
    for (const b of screen.getAllByRole("button", { name: /Thinking|nested tool/ })) fireEvent.click(b);
    expect(await axeViolations(view.container)).toEqual([]);
  });
});
