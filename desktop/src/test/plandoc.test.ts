import { describe, expect, it } from "vitest";
import type { PlanRow, PlanTask, TaskStatus } from "@/lib/types";
import { activePlan, planSteps, splitPlan } from "@/views/planDoc";

const steps = (md: string) => planSteps(splitPlan(md));

describe("splitPlan", () => {
  it("returns one markdown segment when there are no checkboxes", () => {
    expect(splitPlan("# Plan\n\nDo it.")).toEqual([{ kind: "md", text: "# Plan\n\nDo it." }]);
    expect(planSteps(splitPlan("# Plan"))).toEqual([]);
  });

  it("turns checkbox lines into steps and keeps the text around them", () => {
    const segs = splitPlan("# Plan\n\n- [ ] Write it\n- [x] Test it\n\nAfter.");
    expect(segs.map((s) => s.kind)).toEqual(["md", "steps", "md"]);
    expect(planSteps(segs)).toEqual([
      { text: "Write it", done: false },
      { text: "Test it", done: true },
    ]);
  });

  it("joins steps separated only by blank lines", () => {
    const segs = splitPlan("- [ ] a\n\n- [X] b");
    expect(segs).toHaveLength(1);
    expect(planSteps(segs).map((s) => s.done)).toEqual([false, true]);
  });

  it("ignores checkboxes inside code fences", () => {
    const segs = splitPlan("```\n- [ ] not a step\n```");
    expect(planSteps(segs)).toEqual([]);
  });

  it("ignores plain bullets", () => {
    expect(planSteps(splitPlan("- one\n- two"))).toEqual([]);
  });

  it("counts nested, star, plus, uppercase and numbered checkboxes", () => {
    const found = steps("- [ ] a\n  - [x] a1\n* [X] b\n+ [ ] c\n1. [x] d\n2) [ ] e");
    expect(found.map((s) => s.text)).toEqual(["a", "a1", "b", "c", "d", "e"]);
    expect(found.map((s) => s.done)).toEqual([false, true, true, false, true, false]);
  });

  it("a tilde fence is not closed by backticks", () => {
    expect(steps("~~~\n```\n- [ ] no\n~~~\n- [ ] yes").map((s) => s.text)).toEqual(["yes"]);
  });

  it("a longer fence is not closed by a shorter one", () => {
    expect(steps("````md\n```\n- [ ] no\n```\n````\n- [x] yes")).toEqual([{ text: "yes", done: true }]);
  });

  it("a fence line with text after it does not close the fence", () => {
    expect(steps("```\n``` js\n- [ ] no\n```")).toEqual([]);
  });

  it("an unclosed fence hides everything after it", () => {
    expect(steps("- [ ] a\n```\n- [ ] b").map((s) => s.text)).toEqual(["a"]);
  });

  it("handles CRLF line endings", () => {
    const found = steps("- [ ] a\r\n- [x] b\r\n");
    expect(found.map((s) => s.text)).toEqual(["a", "b"]);
    expect(found.map((s) => s.done)).toEqual([false, true]);
  });

  it("needs text after the box", () => {
    expect(steps("- [ ]\n- [ ]   \n-[ ] x\n- [] x\n- [-] x\n10000000000. [ ] x")).toEqual([]);
  });

  it("a checkbox in a block quote is not a step", () => {
    expect(steps("> - [ ] quoted")).toEqual([]);
  });

  it("counts every step of a 1 MB plan", () => {
    const md = Array.from({ length: 40000 }, (_, i) => `- [${i % 2 ? "x" : " "}] step ${i}`).join("\n");
    const found = steps(md);
    expect(found).toHaveLength(40000);
    expect(found.filter((s) => s.done)).toHaveLength(20000);
  });

  it("keeps the text around steps unchanged for rendering", () => {
    expect(splitPlan("Intro\r\n\r\n- [ ] a\r\nOutro")).toEqual([
      { kind: "md", text: "Intro\r\n\r" },
      { kind: "steps", steps: [{ text: "a", done: false }] },
      { kind: "md", text: "Outro" },
    ]);
  });
});

const row = (source: PlanRow["source"], name: string, modified: number, extra: Partial<PlanRow> = {}): PlanRow => ({
  source,
  name,
  title: name,
  heading: true,
  path: `/${name}.md`,
  display_path: `${name}.md`,
  modified,
  size: 1,
  agent: false,
  task: null,
  task_missing: false,
  ...extra,
});

const task = (status: TaskStatus): PlanTask => ({ id: 1, title: "t", status, plan_review: "", plan_approved: false });
const taskRow = (name: string, status: TaskStatus, modified: number, extra: Partial<PlanRow> = {}) => row("task", name, modified, { task: task(status), ...extra });

describe("activePlan", () => {
  it("returns null for an empty list", () => {
    expect(activePlan([], 1000)).toBeNull();
  });

  it("prefers a plan in progress over a newer plan in review", () => {
    const a = taskRow("a", "in_progress", 100);
    const b = taskRow("b", "plan_review", 900);
    expect(activePlan([b, a], 1000)).toBe(a);
  });

  it("treats changes requested like in progress", () => {
    const a = taskRow("a", "changes_requested", 500);
    const b = taskRow("b", "in_progress", 400);
    expect(activePlan([b, a], 1000)).toBe(a);
  });

  it("picks the newest of two tasks in progress", () => {
    const a = taskRow("a", "in_progress", 100);
    const b = taskRow("b", "in_progress", 300);
    expect(activePlan([a, b], 1000)).toBe(b);
    expect(activePlan([b, a], 1000)).toBe(b);
  });

  it("keeps list order on a tie", () => {
    const a = taskRow("a", "in_progress", 200);
    const b = taskRow("b", "in_progress", 200);
    expect(activePlan([a, b], 1000)).toBe(a);
  });

  it("falls back to planning, then backlog", () => {
    const planning = taskRow("p", "planning", 10);
    const backlog = taskRow("b", "backlog", 900);
    expect(activePlan([backlog, planning], 1000)).toBe(planning);
    expect(activePlan([backlog], 1000)).toBe(backlog);
  });

  it("ignores finished tasks and plans without a task", () => {
    const rows = [taskRow("a", "in_review", 5), taskRow("b", "needs_approval", 6), taskRow("c", "done", 7), row("task", "d", 8, { task_missing: true })];
    expect(activePlan(rows, 1000)).toBeNull();
  });

  it("falls back to a Claude Code plan from the last 7 days", () => {
    const nowS = 10 * 86400;
    const fresh = row("claude", "fresh", nowS - 3600);
    const older = row("claude", "older", nowS - 2 * 86400);
    expect(activePlan([fresh, older], nowS)).toBe(fresh);
  });

  it("ignores Claude Code plans older than 7 days and subagent plans", () => {
    const nowS = 10 * 86400;
    const rows = [row("claude", "old", nowS - 8 * 86400), row("claude", "sub", nowS - 60, { agent: true })];
    expect(activePlan(rows, nowS)).toBeNull();
  });

  it("a task plan in backlog beats a newer Claude Code plan", () => {
    const nowS = 10 * 86400;
    const backlog = taskRow("b", "backlog", 1);
    expect(activePlan([row("claude", "c", nowS - 60), backlog], nowS)).toBe(backlog);
  });
});
