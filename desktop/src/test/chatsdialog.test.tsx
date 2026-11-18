import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { ChatsDialog } from "@/terminal/ChatsDialog";

const row = (id: string, title: string, first_prompt: string) => ({ id, started: "", updated: 0, first_prompt, title, tasks: [], context_tokens: 0, total_tokens: 0 });

class FakeApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(): Promise<T> {
    return {
      chats: [row("aaaaaaaa-1", "Sidebar tidy-up", "Tidy the sidebar"), row("bbbbbbbb-2", "", "Fix the login page")],
      last: null,
      running: null,
    } as T;
  }
}

beforeEach(() => setApi(new FakeApi()));

afterEach(() => {
  cleanup();
  queryClient.clear();
});

async function open() {
  render(
    <QueryClientProvider client={queryClient}>
      <ChatsDialog slug="demo" onResume={() => {}} onNew={() => {}} onClose={() => {}} />
    </QueryClientProvider>,
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
}

describe("ChatsDialog titles", () => {
  it("shows the title as the main line with the first prompt under it", async () => {
    await open();
    expect(screen.getByText("Sidebar tidy-up")).toBeTruthy();
    expect(screen.getByText("Tidy the sidebar").className).toContain("muted");
    expect(screen.getByText("Fix the login page")).toBeTruthy();
  });

  it("filters by title", async () => {
    await open();
    fireEvent.change(screen.getByPlaceholderText("Search by title, first message or task number"), { target: { value: "tidy-up" } });
    expect(screen.getByText("Sidebar tidy-up")).toBeTruthy();
    expect(screen.queryByText("Fix the login page")).toBeNull();
  });
});
