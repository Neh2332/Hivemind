import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiClient, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { ChatsDialog } from "@/terminal/ChatsDialog";

const row = (id: string, title: string, first_prompt: string, extra: object = {}) => ({
  id,
  started: "",
  updated: 0,
  first_prompt,
  title,
  tasks: [],
  context_tokens: 0,
  total_tokens: 0,
  source: "transcript",
  chat_id: null,
  ...extra,
});

let running: object | null = null;

class FakeApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(): Promise<T> {
    return {
      chats: [
        row("aaaaaaaa-1", "Sidebar tidy-up", "Tidy the sidebar"),
        row("bbbbbbbb-2", "", "Fix the login page"),
        row("cccccccc-3", "", "Add dark mode", { source: "chat", chat_id: "abc123def456" }),
      ],
      last: running ? "cccccccc-3" : null,
      running,
    } as T;
  }
}

beforeEach(() => {
  running = null;
  setApi(new FakeApi());
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

async function open(onResume: (id: string) => void = () => {}) {
  render(
    <QueryClientProvider client={queryClient}>
      <ChatsDialog slug="demo" onResume={onResume} onNew={() => {}} onClose={() => {}} />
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

  it("marks Hivemind chats and resumes one by its session id", async () => {
    const resumed: string[] = [];
    await open((id) => resumed.push(id));
    expect(screen.getAllByText(/Hivemind chat/)).toHaveLength(1);
    const buttons = screen.getAllByRole("button", { name: /Resume/ });
    fireEvent.click(buttons[buttons.length - 1]);
    expect(resumed).toEqual(["cccccccc-3"]);
  });

  it("shows the open chat as open now when the chat state is returned", async () => {
    running = { chat_id: "abc123def456", state: "idle", session_id: "cccccccc-3" };
    await open();
    expect(screen.getByText("open now")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /Resume/ })).toHaveLength(2);
  });
});
