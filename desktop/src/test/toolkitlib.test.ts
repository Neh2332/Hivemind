import { beforeEach, describe, expect, it } from "vitest";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { useToasts } from "@/lib/toast";
import { createBead, recheckTools, resetAutopilot, setBeadStatus, setToolEnabled, startAutopilot, stopAutopilot } from "@/lib/toolkit";

class FailingApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(): Promise<T> {
    throw new ApiError(500, "server said no");
  }
}

beforeEach(() => {
  setApi(new FailingApi());
  useToasts.setState({ toasts: [] });
});

describe("toolkit actions", () => {
  it("every failed toolkit action names what failed", async () => {
    const toastOf = async (action: () => Promise<unknown>) => {
      useToasts.setState({ toasts: [] });
      await action();
      return useToasts.getState().toasts.map((t) => [t.kind, t.title, t.body]);
    };
    const cases: [() => Promise<unknown>, string][] = [
      [() => setToolEnabled("demo", "gelato", true), "Couldn't turn gelato on"],
      [() => setToolEnabled("demo", "serena", false), "Couldn't turn serena off"],
      [() => recheckTools("demo"), "Couldn't check the tools"],
      [() => startAutopilot("demo"), "Couldn't start Autopilot"],
      [() => stopAutopilot("demo"), "Couldn't stop Autopilot"],
      [() => resetAutopilot("demo"), "Couldn't reset Autopilot"],
      [() => createBead("demo", { title: "x", type: "task", priority: 2, description: "", blocked_by: [] }), "Couldn't create the Beads issue"],
      [() => setBeadStatus("demo", "bd-12", "close", "done"), "Couldn't close bd-12"],
    ];
    for (const [action, title] of cases) expect(await toastOf(action)).toEqual([["error", title, "server said no"]]);
  });
});
