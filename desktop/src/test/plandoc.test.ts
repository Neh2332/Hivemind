import { describe, expect, it } from "vitest";
import { planSteps, splitPlan } from "@/views/planDoc";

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
});
