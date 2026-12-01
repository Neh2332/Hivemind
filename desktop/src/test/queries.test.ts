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

  it("events no longer refresh the task diff", () => {
    const keys = invalidated("demo", ["events"]);
    expect(keys).not.toContain(JSON.stringify(["task-diff", "demo"]));
    expect(keys).not.toContain(JSON.stringify(["task-diff-file", "demo"]));
    expect(keys).toContain(JSON.stringify(["reviews", "demo"]));
    expect(keys).toContain(JSON.stringify(["beads", "demo"]));
  });

  it("refreshes accounts on the global accounts topic", () => {
    expect(invalidated(null, ["accounts"])).toContain(JSON.stringify(["accounts"]));
    expect(invalidated(null, ["workspaces"])).not.toContain(JSON.stringify(["accounts"]));
  });

  it("refreshes accounts when a workspace status line changes", () => {
    expect(invalidated("demo", ["statusline"])).toContain(JSON.stringify(["accounts"]));
    expect(invalidated("demo", ["agents"])).not.toContain(JSON.stringify(["accounts"]));
  });
});
