import { describe, expect, it } from "vitest";
import { buildRows, chatAgents, inSubtree, prOf, type Row } from "@/chat/derive";
import { type Entry, sliceFrom } from "@/chat/Timeline";
import type { ChatItem, ToolStatus } from "@/chat/types";
import type { Approval } from "@/lib/types";

type Items = Record<string, ChatItem>;

const user = (id: string): ChatItem => ({ id, kind: "user", text: id });
const assistant = (id: string, parent?: string): ChatItem => ({ id, kind: "assistant", parent });
const tool = (id: string, name: string, parent?: string, status: ToolStatus = "done", extra: Partial<ChatItem["tool"]> = {}, ts?: string): ChatItem => ({
  id,
  kind: "tool",
  parent,
  ts,
  tool: { name, status, ...extra },
});
const agent = (id: string, parent?: string, status: ToolStatus = "running", description = "Developer: fix it", ts?: string): ChatItem => ({
  ...tool(id, "Agent", parent, status, { input: { subagent_type: "dev", description } }, ts),
});
const request = (id: string, toolUseId: string, state: "pending" | "answered" = "pending"): ChatItem => ({
  id,
  kind: "request",
  request: { kind: "approval", tool_use_id: toolUseId, state },
});

const index = (list: ChatItem[]): { order: string[]; items: Items } => ({ order: list.map((i) => i.id), items: Object.fromEntries(list.map((i) => [i.id, i])) });
const types = (rows: Row[]) => rows.map((r) => r.type);
const approval = (tool_use_id?: string): Approval => ({ id: "ap", tool_use_id });

describe("buildRows root", () => {
  it("buildRows without root skips parented items", () => {
    const { order, items } = index([user("u1"), agent("a1"), tool("t1", "Read", "a1"), assistant("m1", "a1"), assistant("m2")]);
    expect(types(buildRows(order, items))).toEqual(["user", "work", "assistant"]);
    expect(types(buildRows(order, items, null))).toEqual(["user", "work", "assistant"]);
  });

  it("buildRows with root shows only items whose parent is the root, after a brief row", () => {
    const { order, items } = index([user("u1"), agent("a1"), tool("t1", "Read", "a1"), tool("t2", "Read"), assistant("m1", "a1"), assistant("m2")]);
    const rows = buildRows(order, items, "a1");
    expect(types(rows)).toEqual(["brief", "work", "assistant"]);
    expect(rows[0]).toMatchObject({ key: "a1:brief", item: items.a1 });
    const work = rows[1] as Extract<Row, { type: "work" }>;
    expect(work.steps.map((s) => s.item.id)).toEqual(["t1"]);
    expect(rows[2]).toMatchObject({ key: "m1" });
  });

  it("a nested agent under the root becomes an Agent step with kids", () => {
    const { order, items } = index([agent("a1"), agent("a2", "a1"), tool("t1", "Read", "a2")]);
    const rows = buildRows(order, items, "a1");
    const work = rows[1] as Extract<Row, { type: "work" }>;
    expect(work.steps).toHaveLength(1);
    expect(work.steps[0].item.id).toBe("a2");
    expect(work.steps[0].kids.map((k) => k.item.id)).toEqual(["t1"]);
  });

  it("a request whose tool is in the subtree is kept, one outside is dropped", () => {
    const plan = (id: string, toolUseId: string): ChatItem => ({ id, kind: "request", request: { kind: "plan", tool_use_id: toolUseId, state: "pending" } });
    const { order, items } = index([agent("a1"), tool("t1", "Read", "a1"), tool("t2", "Read"), plan("r1", "t1"), plan("r2", "t2")]);
    expect(buildRows(order, items, "a1").filter((r) => r.type === "request").map((r) => r.key)).toEqual(["r1"]);
    expect(buildRows(order, items).filter((r) => r.type === "request").map((r) => r.key)).toEqual(["r1", "r2"]);
  });

  it("result row appears when the agent finished without assistant text and not otherwise", () => {
    const quiet = index([agent("a1", undefined, "done"), tool("t1", "Read", "a1")]);
    expect(types(buildRows(quiet.order, quiet.items, "a1"))).toEqual(["brief", "work", "result"]);
    expect(buildRows(quiet.order, quiet.items, "a1")[2]).toMatchObject({ key: "a1:result", item: quiet.items.a1 });
    const spoke = index([agent("a1", undefined, "done"), assistant("m1", "a1")]);
    expect(types(buildRows(spoke.order, spoke.items, "a1"))).toEqual(["brief", "assistant"]);
    const running = index([agent("a1")]);
    expect(types(buildRows(running.order, running.items, "a1"))).toEqual(["brief"]);
  });

  it("pr row follows the work row with a gh pr create step", () => {
    const url = "https://github.com/acme/app/pull/12";
    const { order, items } = index([tool("t1", "Bash", undefined, "done", { command: 'gh pr create --title "Add it"', output: `Creating\n${url}\n` }), tool("t2", "Read")]);
    const rows = buildRows(order, items);
    expect(types(rows)).toEqual(["work", "pr"]);
    expect(rows[1]).toMatchObject({ key: "t1:pr", item: items.t1, pr: { url, number: 12, title: "Add it" } });
  });
});

describe("inSubtree", () => {
  it("handles direct, nested, unrelated and cyclic chains", () => {
    const { items } = index([agent("a1"), agent("a2", "a1"), tool("t1", "Read", "a2"), tool("t2", "Read"), request("r1", "t1")]);
    expect(inSubtree(items, "a1", "a1")).toBe(true);
    expect(inSubtree(items, "a2", "a1")).toBe(true);
    expect(inSubtree(items, "t1", "a1")).toBe(true);
    expect(inSubtree(items, "r1", "a1")).toBe(true);
    expect(inSubtree(items, "t2", "a1")).toBe(false);
    expect(inSubtree(items, "missing", "a1")).toBe(false);
    const loop = index([tool("x", "Read", "y"), tool("y", "Read", "x")]).items;
    expect(inSubtree(loop, "x", "a1")).toBe(false);
  });
});

describe("chatAgents", () => {
  it("marks running as working", () => {
    const { order, items } = index([user("u1"), agent("a1", undefined, "running", "Developer: fix it", "2026-01-01T00:00:00Z")]);
    expect(chatAgents(order, items, [])).toEqual([{ id: "a1", name: "Developer: fix it", task: "fix it", status: "working", since: Date.parse("2026-01-01T00:00:00Z") }]);
  });

  it("marks a pending request in the subtree as waiting", () => {
    const { order, items } = index([user("u1"), agent("a1"), tool("t1", "Bash", "a1", "running"), request("r1", "t1")]);
    expect(chatAgents(order, items, []).map((a) => a.status)).toEqual(["waiting"]);
    const answered = index([user("u1"), agent("a1"), tool("t1", "Bash", "a1", "running"), request("r1", "t1", "answered")]);
    expect(chatAgents(answered.order, answered.items, []).map((a) => a.status)).toEqual(["working"]);
  });

  it("marks an approval with a tool_use_id in the subtree as waiting", () => {
    const { order, items } = index([user("u1"), agent("a1"), tool("t1", "Bash", "a1", "running"), tool("t2", "Bash")]);
    expect(chatAgents(order, items, [approval("t1")]).map((a) => a.status)).toEqual(["waiting"]);
    expect(chatAgents(order, items, [approval("t2"), approval()]).map((a) => a.status)).toEqual(["working"]);
  });

  it("marks finished as done", () => {
    const { order, items } = index([user("u1"), agent("a1", undefined, "done")]);
    expect(chatAgents(order, items, []).map((a) => a.status)).toEqual(["done"]);
  });

  it("drops finished agents from earlier turns unless kept", () => {
    const { order, items } = index([agent("a1", undefined, "done"), agent("a2"), user("u1"), agent("a3", undefined, "done")]);
    expect(chatAgents(order, items, []).map((a) => a.id)).toEqual(["a2", "a3"]);
    expect(chatAgents(order, items, [], "a1").map((a) => a.id)).toEqual(["a1", "a2", "a3"]);
  });

  it("suffixes duplicate names", () => {
    const { order, items } = index([user("u1"), agent("a1"), agent("a2"), agent("a3"), { ...agent("a4"), tool: { name: "Agent", status: "running" as const, input: { description: "Other" } } }]);
    expect(chatAgents(order, items, []).map((a) => a.name)).toEqual(["Developer: fix it", "Developer: fix it 2", "Developer: fix it 3", "Other"]);
  });
});

describe("sliceFrom", () => {
  const row = (key: string): Entry => ({ type: "row", row: { type: "user", key, item: user(key) } });
  const day: Entry = { type: "day", key: "d", label: "Today" };
  const head: Entry = { type: "head", key: "h", model: null, latest: false };
  const entries: Entry[] = [row("a"), day, head, row("b"), row("c"), head, row("d")];
  const first = (i: number) => (entries[i] as Extract<Entry, { type: "row" }>).row;

  it("starts at the day divider and turn head just before the first visible row", () => {
    expect(sliceFrom(entries, first(3))).toBe(1);
    expect(sliceFrom(entries, first(6))).toBe(5);
  });

  it("starts at the row itself when nothing precedes it", () => {
    expect(sliceFrom(entries, first(4))).toBe(4);
    expect(sliceFrom(entries, first(0))).toBe(0);
  });
});

describe("prOf", () => {
  const url = "https://github.com/acme/app/pull/7";
  const bash = (command: string, output: string, status: ToolStatus = "done", name = "Bash") => tool("t", name, undefined, status, { command, output });

  it("reads the url, number, --title and --base", () => {
    expect(prOf(bash("gh pr create --title 'Fix: it' --base main --head feat/x --body b", `${url}\n`))).toEqual({ url, number: 7, title: "Fix: it", base: "main", head: "feat/x" });
    expect(prOf(bash("gh pr create --title=Bare --base=dev", url))).toEqual({ url, number: 7, title: "Bare", base: "dev" });
    expect(prOf(bash("gh pr create --fill", url, "done", "PowerShell"))).toEqual({ url, number: 7 });
  });

  it("reads -t and -B", () => {
    expect(prOf(bash('gh pr create -t "Short title" -B main -H topic', url))).toEqual({ url, number: 7, title: "Short title", base: "main", head: "topic" });
  });

  it("ignores flags that appear inside a quoted --body", () => {
    expect(prOf(bash('gh pr create --body "use -t here" --title "Real"', url))).toEqual({ url, number: 7, title: "Real" });
    expect(prOf(bash("gh pr create -b 'see --base x' --base main", url))).toEqual({ url, number: 7, base: "main" });
  });

  it("returns null without a PR url, for other commands, and for failed tools", () => {
    expect(prOf(bash("gh pr create --fill", "no url here"))).toBeNull();
    expect(prOf(bash("gh pr view 7", url))).toBeNull();
    expect(prOf(bash("gh pr create --fill", url, "error"))).toBeNull();
    expect(prOf(tool("t", "Read", undefined, "done", { command: "gh pr create", output: url }))).toBeNull();
    expect(prOf(assistant("m"))).toBeNull();
  });
});
