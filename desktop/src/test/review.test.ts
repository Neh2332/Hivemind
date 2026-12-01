import { describe, expect, it } from "vitest";
import { parseDiff } from "@/components/DiffView";
import { reviewItems } from "@/lib/review";
import { hunksOf } from "@/views/ReviewView";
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

describe("hunksOf", () => {
  it("groups lines under their hunk header and drops file meta", () => {
    const hunks = hunksOf(parseDiff(["diff --git a/x b/x", "--- a/x", "+++ b/x", "@@ -1,2 +1,2 @@", " keep", "-old", "+new", "@@ -9 +9 @@", "+tail", ""].join("\n")));
    expect(hunks.map((h) => h.range)).toEqual(["@@ -1,2 +1,2 @@", "@@ -9 +9 @@"]);
    expect(hunks[0].lines.map((l) => l.kind)).toEqual(["ctx", "del", "add"]);
    expect(hunks[1].lines.map((l) => l.kind)).toEqual(["add"]);
  });

  it("returns nothing for an empty diff", () => {
    expect(hunksOf(parseDiff(""))).toEqual([]);
  });
});
