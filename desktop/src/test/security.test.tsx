import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { useApp } from "@/store";
import { SecurityView } from "@/views/SecurityView";
import { FIXTURES } from "./fixtures";

class FakeApi extends ApiClient {
  calls: string[] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string): Promise<T> {
    this.calls.push(`${method} ${path}`);
    if (method !== "GET") return { ok: true, message: "done" } as T;
    for (const [re, value] of FIXTURES) if (re.test(path.split("?")[0])) return structuredClone(value) as T;
    throw new Error(`no fixture for ${path}`);
  }
}

let fake: FakeApi;

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  useApp.setState({ slug: "demo" });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("SecurityView", () => {
  it("answers a finding by its id", async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <SecurityView />
      </QueryClientProvider>,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Allow" }));
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(fake.calls.some((c) => c.startsWith("POST ") && c.endsWith("/security/20260101T000000Z-0123456789abcdef"))).toBe(true);
  });
});
