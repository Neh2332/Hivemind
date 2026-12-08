import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useChanges } from "@/chat/changes";
import { claimKey, useChatClaims } from "@/chat/claims";
import { usePicked } from "@/chat/pick";
import { EMPTY_SLICE, useChat } from "@/chat/store";
import type { ChatItem } from "@/chat/types";
import { ApiClient, setApi } from "@/lib/api";
import { on } from "@/lib/bus";
import { useDialogs } from "@/lib/dialogs";
import { queryClient } from "@/lib/queries";
import { useApp } from "@/store";
import { HomeColumn } from "@/views/HomeColumn";
import { axeViolations } from "./a11y";
import { FIXTURES } from "./fixtures";

let noApprovals = false;
let noNotes = false;
let created = false;
let calls: { method: string; path: string; body?: unknown }[] = [];

class FakeApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const bare = path.split("?")[0];
    calls.push({ method, path: bare, body });
    if (method === "POST" && bare.endsWith("/notes")) created = true;
    if (method === "POST" && bare.endsWith("/notes")) return { id: "fresh", title: "Untitled", updated: Date.now() / 1000, preview: "", size: 0 } as T;
    if (method === "PUT" && bare.includes("/notes/")) return { id: "inbox", title: "Inbox", updated: Date.now() / 1000, preview: "", size: 0 } as T;
    if (method !== "GET") return { message: "ok" } as T;
    if (bare.endsWith("/notes") && noNotes) return [] as T;
    const fresh = { id: "fresh", title: "Untitled", updated: Date.now() / 1000 + 10, preview: "", size: 0 };
    if (created && bare.endsWith("/notes")) return [fresh, ...(FIXTURES.find(([re]) => re.test(bare))![1] as unknown[])] as T;
    if (created && bare.endsWith("/notes/fresh")) return { ...fresh, body: "" } as T;
    if (bare.endsWith("/approvals") && noApprovals) return [] as T;
    for (const [re, value] of FIXTURES) if (re.test(bare)) return structuredClone(value) as T;
    throw new Error(`no fixture for ${path}`);
  }
}

const seed = (list: ChatItem[], state: Record<string, unknown> = {}) =>
  act(() => {
    useChat.setState({
      chats: { demo: { ...EMPTY_SLICE, items: Object.fromEntries(list.map((i) => [i.id, i])), order: list.map((i) => i.id), state: { ...EMPTY_SLICE.state, ...state } as typeof EMPTY_SLICE.state, synced: true } },
    });
  });

const userItem: ChatItem = { id: "u1", kind: "user", text: "go" };
const agentItem = (status: "running" | "done", description = "Reviewer: check the diff"): ChatItem => ({
  id: "a1",
  kind: "tool",
  tool: { name: "Agent", status, input: { subagent_type: "Reviewer", description } },
});
const todo = (status: string): ChatItem => ({
  id: "td",
  kind: "tool",
  tool: { name: "TodoWrite", status: "done", input: { todos: [{ content: "Write it", status, activeForm: "Writing it" }] } },
});
const edit: ChatItem = {
  id: "e1",
  kind: "tool",
  tool: { name: "Edit", status: "done", path: "notes.txt", hunks: [{ old_start: 1, old_lines: 1, new_start: 1, new_lines: 2, lines: [" alpha", "+beta"] }] },
};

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
  noApprovals = false;
  noNotes = false;
  created = false;
  calls = [];
  useApp.setState({ slug: "demo", view: "chat", openPlan: null, hiddenAgents: {} });
  useChat.setState({ chats: {} });
  usePicked.setState({ ids: {} });
  useChatClaims.setState({ ids: {} });
  useChanges.setState({ open: {}, at: null });
  useDialogs.setState({ confirm: null });
});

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

  it("focuses the terminal for the manager and Manage opens the team view", async () => {
    await mount();
    let focused = 0;
    const off = on("terminal:focus", () => focused++);
    const user = userEvent.setup();
    await user.click(within(screen.getByRole("list", { name: "Agents" })).getByRole("button", { name: /Manager/ }));
    off();
    expect(focused).toBe(1);
    await user.click(screen.getByRole("button", { name: "Manage" }));
    expect(useApp.getState().view).toBe("team");
  });

  it("shows no plan or pull request tiles and asks for neither", async () => {
    await mount();
    expect(screen.queryByRole("button", { name: /^Plan/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Pull requests/ })).toBeNull();
    expect(calls.some((c) => c.path.includes("/plans") || c.path.endsWith("/github/pulls"))).toBe(false);
  });

  it("shows the shells under the notes with their latest output", async () => {
    await mount();
    const card = screen.getByRole("region", { name: "Shells" });
    const notes = screen.getByRole("region", { name: "Notes" });
    expect(notes.compareDocumentPosition(card)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(within(card).getByText("1 running, 0 ended")).toBeTruthy();
    const list = within(card).getByRole("list", { name: "Shells" });
    expect(within(list).getByText("Metro bundler")).toBeTruthy();
    expect(within(list).getByText("running")).toBeTruthy();
    expect(within(list).getByRole("region", { name: "Latest output of Metro bundler" }).textContent).toBe("Metro waiting on http://localhost:8081");
    await userEvent.setup().click(within(card).getByRole("button", { name: "All shells" }));
    expect(useApp.getState().view).toBe("run");
  });

  it("Stop on a running shell asks first and then stops it", async () => {
    await mount();
    const card = screen.getByRole("region", { name: "Shells" });
    await userEvent.setup().click(within(card).getByRole("button", { name: "Stop Metro bundler" }));
    expect(useDialogs.getState().confirm?.title).toMatch(/^Stop /);
    await act(async () => useDialogs.getState().confirm!.resolve(null));
    expect(calls.some((c) => c.path.endsWith("/stop"))).toBe(false);
    await userEvent.setup().click(within(card).getByRole("button", { name: "Stop Metro bundler" }));
    await act(async () => useDialogs.getState().confirm!.resolve("ok"));
    await settle();
    expect(calls.some((c) => c.method === "POST" && c.path === "/api/ws/demo/shells/bmetro01/stop")).toBe(true);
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

  it("sections appear in the order Team, Plan, Notes, Shells, Changed files", async () => {
    seed([userItem, todo("pending"), edit]);
    await mount();
    const names = [...document.querySelectorAll(".session-panel > section h2")].map((h) => h.textContent);
    expect(names).toEqual(["Team", "Plan", "Notes", "Shells", "Changed files"]);
  });

  it("Plan shows only while a todo is not completed", async () => {
    seed([userItem, todo("completed")]);
    await mount();
    expect(screen.queryByRole("region", { name: "Plan" })).toBeNull();
    seed([userItem, todo("in_progress")]);
    expect(within(screen.getByRole("region", { name: "Plan" })).getByText("Writing it")).toBeTruthy();
  });

  it("Team lists a running chat subagent as Working", async () => {
    seed([userItem, agentItem("running")]);
    await mount();
    const row = within(screen.getByRole("list", { name: "Agents" })).getByRole("button", { name: /^Reviewer: check the diff/ });
    expect(within(row).getByText("Working")).toBeTruthy();
    expect(row.getAttribute("data-status")).toBe("working");
  });

  it("Team lists a subagent with a pending request as Waiting", async () => {
    const ask: ChatItem = { id: "r1", kind: "request", request: { kind: "approval", tool_use_id: "t1", state: "pending" } as never };
    const inner: ChatItem = { id: "t1", kind: "tool", parent: "a1", tool: { name: "Bash", status: "running" } };
    seed([userItem, agentItem("running"), inner, ask]);
    await mount();
    const row = within(screen.getByRole("list", { name: "Agents" })).getByRole("button", { name: /^Reviewer: check the diff/ });
    expect(within(row).getByText("Waiting")).toBeTruthy();
  });

  it("Team lists a finished subagent as Done", async () => {
    seed([userItem, agentItem("done")]);
    await mount();
    const row = within(screen.getByRole("list", { name: "Agents" })).getByRole("button", { name: /^Reviewer: check the diff/ });
    expect(within(row).getByText("Done")).toBeTruthy();
  });

  it("Team lists an overview agent outside the chat as Idle", async () => {
    const ov = FIXTURES.find(([re]) => re.test("/api/ws/demo/overview"))![1] as { agents: { status: string }[] };
    queryClient.setQueryData(["overview", "demo"], { ...structuredClone(ov), agents: ov.agents.map((a) => ({ ...a, status: "idle" })) });
    await mount();
    const row = within(screen.getByRole("list", { name: "Agents" })).getByRole("button", { name: /^Explorer/ });
    expect(within(row).getByText("Idle")).toBeTruthy();
  });

  it("Team shows a chat subagent once when the overview lists it under its role title", async () => {
    const ov = FIXTURES.find(([re]) => re.test("/api/ws/demo/overview"))![1] as { agents: { id: string; description: string }[] };
    queryClient.setQueryData(["overview", "demo"], { ...structuredClone(ov), agents: ov.agents.map((a) => (a.id === "sub:x1" ? { ...a, description: "Reviewer: check the diff" } : a)) });
    seed([userItem, agentItem("running")]);
    await mount();
    const list = within(screen.getByRole("list", { name: "Agents" }));
    expect(list.getAllByRole("button", { name: /^Reviewer: check the diff/ })).toHaveLength(1);
    expect(list.queryByRole("button", { name: /^Explorer/ })).toBeNull();
  });

  it("clicking a chat subagent picks it and marks the row pressed", async () => {
    seed([userItem, agentItem("running")]);
    await mount();
    const list = within(screen.getByRole("list", { name: "Agents" }));
    const manager = list.getByRole("button", { name: /Manager/ });
    expect(manager.getAttribute("aria-pressed")).toBe("true");
    await userEvent.setup().click(list.getByRole("button", { name: /^Reviewer: check the diff/ }));
    expect(usePicked.getState().ids.demo).toBe("a1");
    expect(list.getByRole("button", { name: /^Reviewer: check the diff/ }).getAttribute("aria-pressed")).toBe("true");
    expect(manager.getAttribute("aria-pressed")).toBe("false");
  });

  it("clicking an overview agent opens the team view, or its task when it has one", async () => {
    const ov = FIXTURES.find(([re]) => re.test("/api/ws/demo/overview"))![1] as { agents: { id: string; task: number | null }[] };
    queryClient.setQueryData(["overview", "demo"], { ...structuredClone(ov), agents: ov.agents.map((a) => (a.id === "sub:x1" ? { ...a, task: null } : a)) });
    await mount();
    const list = within(screen.getByRole("list", { name: "Agents" }));
    await userEvent.setup().click(list.getByRole("button", { name: /^Explorer/ }));
    expect(useApp.getState().view).toBe("team");
    await userEvent.setup().click(list.getByRole("button", { name: /^Developer/ }));
    expect(useApp.getState().view).toBe("board");
  });

  it("the remove button hides a chat subagent and clears its pick", async () => {
    seed([userItem, agentItem("running")]);
    usePicked.setState({ ids: { demo: "a1" } });
    await mount();
    const list = within(screen.getByRole("list", { name: "Agents" }));
    expect(list.queryByRole("button", { name: /Remove Manager/ })).toBeNull();
    await userEvent.setup().click(list.getByRole("button", { name: "Remove Reviewer: check the diff from the list" }));
    expect(list.queryByRole("button", { name: /^Reviewer: check the diff/ })).toBeNull();
    expect(usePicked.getState().ids.demo ?? null).toBeNull();
    expect("demo:a1" in useApp.getState().hiddenAgents).toBe(true);
  });

  it("a removed overview agent comes back after new activity", async () => {
    await mount();
    const list = within(screen.getByRole("list", { name: "Agents" }));
    await userEvent.setup().click(list.getByRole("button", { name: "Remove Explorer from the list" }));
    expect(list.queryByRole("button", { name: /^Explorer/ })).toBeNull();
    const ov = FIXTURES.find(([re]) => re.test("/api/ws/demo/overview"))![1] as { agents: { id: string; last_ts: number }[] };
    act(() => queryClient.setQueryData(["overview", "demo"], { ...structuredClone(ov), agents: ov.agents.map((a) => (a.id === "sub:x1" ? { ...a, last_ts: Date.now() / 1000 + 5 } : a)) }));
    expect(await list.findByRole("button", { name: /^Explorer/ })).toBeTruthy();
  });

  it("approvals claimed inline are not repeated in the panel", async () => {
    await mount();
    expect(screen.getByRole("region", { name: "Waiting for approval" })).toBeTruthy();
    const id = (FIXTURES.find(([re]) => re.test("/api/ws/demo/approvals"))![1] as { id: string }[])[0].id;
    act(() => useChatClaims.getState().claim("owner", "demo", [id]));
    expect(claimKey("demo", id) in useChatClaims.getState().ids).toBe(true);
    expect(screen.queryByRole("region", { name: "Waiting for approval" })).toBeNull();
  });

  it("changed file row shows +1 and 0 removed with sr words and opens the changes", async () => {
    seed([userItem, edit]);
    await mount();
    const row = screen.getByRole("button", { name: "Review changes to notes.txt, 1 added, 0 removed" });
    expect(row.textContent).toContain("+1");
    await userEvent.setup().click(row);
    expect(useChanges.getState().open.demo).toBe(true);
    expect(useChanges.getState().at?.path).toBe("notes.txt");
  });

  it("Saved status shows the age", async () => {
    await mount();
    expect(within(screen.getByRole("region", { name: "Notes" })).getByRole("status").textContent).toMatch(/Saved (just now|\d+[smhd] ago)/);
  });

  it("has no axe violations", async () => {
    const { container } = await mount();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("has no axe violations with no notes yet", async () => {
    noNotes = true;
    const { container } = await mount();
    expect(await axeViolations(container)).toEqual([]);
  });
});
