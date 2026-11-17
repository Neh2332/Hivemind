import { afterEach, describe, expect, it, vi } from "vitest";
import { applyChange, queryClient } from "@/lib/queries";

function invalidated(workspace: string | null, topics: string[]): string[] {
  const spy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue(undefined);
  applyChange(workspace, topics);
  const keys = spy.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown[] }).queryKey));
  spy.mockRestore();
  return keys;
}

afterEach(() => vi.restoreAllMocks());

describe("applyChange", () => {
  it("refreshes the task diff and the workspace list when tasks change", () => {
    const keys = invalidated("demo", ["tasks"]);
    expect(keys).toContain(JSON.stringify(["task-diff", "demo"]));
    expect(keys).toContain(JSON.stringify(["task-diff-file", "demo"]));
    expect(keys).toContain(JSON.stringify(["workspaces"]));
  });

  it("refreshes the plans list and plan detail when tasks change", () => {
    const keys = invalidated("demo", ["tasks"]);
    expect(keys).toContain(JSON.stringify(["plans", "demo"]));
    expect(keys).toContain(JSON.stringify(["plan", "demo"]));
  });

  it("leaves the workspace list alone for agent changes", () => {
    expect(invalidated("demo", ["agents"])).not.toContain(JSON.stringify(["workspaces"]));
  });

  it("refreshes the workspace list when approvals change", () => {
    expect(invalidated("demo", ["approvals"])).toContain(JSON.stringify(["workspaces"]));
  });

  it("refreshes the task diff when events arrive", () => {
    expect(invalidated("demo", ["events"])).toContain(JSON.stringify(["task-diff", "demo"]));
  });
});
