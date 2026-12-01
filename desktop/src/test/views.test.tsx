import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { ApiClient, setApi } from "@/lib/api";
import { useDialogs } from "@/lib/dialogs";
import { queryClient } from "@/lib/queries";
import { LiveStream, setStream } from "@/lib/stream";
import { useApp, type ViewId } from "@/store";
import { ViewHost } from "@/views/ViewHost";
import { FIXTURES, TOOLKIT_GELATO_OFF } from "./fixtures";

class FakeApi extends ApiClient {
  calls: string[] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string): Promise<T> {
    this.calls.push(`${method} ${path}`);
    const bare = path.split("?")[0];
    for (const [re, value] of FIXTURES) if (re.test(bare)) return structuredClone(value) as T;
    if (method !== "GET") return { ok: true, message: "done" } as T;
    throw new Error(`no fixture for ${path}`);
  }
}

const errors: string[] = [];

beforeAll(() => {
  setApi(new FakeApi());
  setStream(new LiveStream(new FakeApi()));
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(console, "error").mockImplementation((...args) => errors.push(args.map(String).join(" ")));
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  errors.length = 0;
});

async function show(view: ViewId) {
  useApp.setState({ slug: "demo", view, openTask: null });
  render(
    <QueryClientProvider client={queryClient}>
      <ViewHost />
      <Dialogs />
    </QueryClientProvider>,
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
}

const EXPECT: [ViewId, RegExp][] = [
  ["home", /Your hives/],
  ["team", /Ask Claude to add an agent/],
  ["board", /Task number 3/],
  ["build", /Build next task/],
  ["review", /Approvals/],
  ["plans", /Login flow plan/],
  ["activity", /user: hi/],
  ["channels", /dev ↔ manager/],
  ["notes", /Launch plan/],
  ["git", /Source control/],
  ["files", /README\.md/],
  ["github", /Dark mode/],
  ["memory", /We chose/],
  ["security", /ignore previous/],
  ["settings", /Remote Control for new chats/],
  ["gelato", /Orders and print jobs/],
  ["gelato-area", /Gelato dashboards/],
  ["gelato-drafts", /Gelato drafts/],
  ["gelato-skills", /Gelato skills/],
  ["inbox", /would like to run a command/],
  ["run", /Start Metro/],
  ["history", /Fix the login page/],
  ["context", /Manager context/],
  ["usage", /Runs today/],
  ["environment", /read environment files/],
  ["notifications", /Chime for approvals/],
];

describe("every view renders against the API", () => {
  for (const [view, text] of EXPECT) {
    it(view, async () => {
      await show(view);
      expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);
      expect(errors.filter((e) => !e.includes("act("))).toEqual([]);
    });
  }

  it("a gelato view shows GelatoOff when the station is off", async () => {
    queryClient.setQueryData(["toolkit", "demo"], TOOLKIT_GELATO_OFF);
    await show("gelato-drafts");
    expect(await screen.findByText("Gelato is off in this workspace.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Turn on" })).toBeTruthy();
    expect(screen.queryByText(/Loading Gelato drafts/)).toBeNull();
  });

  it("task drawer opens with plan and actions", async () => {
    await show("board");
    act(() => useApp.getState().showTask(1));
    expect(await screen.findByText(/Nudge Claude/)).toBeTruthy();
    expect(await screen.findByText(/^Approve$/)).toBeTruthy();
    expect(await screen.findByText(/Make it/)).toBeTruthy();
  });

  it("notepad opens the inbox note for editing", async () => {
    await show("notes");
    expect(await screen.findByDisplayValue(/first idea about caching/)).toBeTruthy();
  });

  it("past chats list renders with resume", async () => {
    const { ChatsDialog } = await import("@/terminal/ChatsDialog");
    render(
      <QueryClientProvider client={queryClient}>
        <ChatsDialog slug="demo" onResume={() => undefined} onNew={() => undefined} onClose={() => undefined} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Fix the login page")).toBeTruthy();
    expect(await screen.findByRole("button", { name: /Resume/ })).toBeTruthy();
  });

  it("new pull request dialog prefills from the compare", async () => {
    await show("git");
    act(() => useDialogs.getState().openNewPr({ head: "feature/dark" }));
    expect(await screen.findByText(/Open a pull request/)).toBeTruthy();
    expect(await screen.findByDisplayValue("Feature work")).toBeTruthy();
    act(() => useDialogs.getState().openNewPr(null));
  });
});
