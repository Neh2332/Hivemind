import { describe, expect, it } from "vitest";
import { reviewItems } from "@/lib/review";
import type { TaskSummary } from "@/lib/types";

const task = (id: number, status: string, extra: Partial<TaskSummary> = {}) => ({ id, status, plan_review: "", plan_approved: false, ...extra }) as TaskSummary;

describe("reviewItems", () => {
  it("skips a plan that is already approved, so the badge matches the list", () => {
    expect(reviewItems([], [task(5, "plan_review", { plan_approved: true })], [])).toEqual([]);
  });

  it("lists waiting plans and finished work", () => {
    const items = reviewItems([], [task(1, "plan_review"), task(2, "needs_approval"), task(3, "done")], []);
    expect(items.map((i) => i.key)).toEqual(["p-1", "c-2"]);
  });

  it("leaves out tool permission entries", () => {
    const needs = [{ text: "approve? Bash", task: null, line: "", kind: "tool" as const }, { text: "pick one", task: 4, line: "- x", kind: "log" as const }];
    expect(reviewItems([], [], needs).map((i) => i.kind)).toEqual(["needs"]);
  });
});
