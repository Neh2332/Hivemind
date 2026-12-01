import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import type { Channel, ChannelMessage } from "@/lib/types";
import { useApp } from "@/store";
import { ChannelsPanel } from "@/views/ChannelsView";
import { axeViolations, renderView } from "./a11y";
import { FIXTURES } from "./fixtures";

const message = (sender: string, recipient: string, body: string, ts: string, task: number | null = null, flags: string[] = []): ChannelMessage => ({
  ts,
  sender,
  recipient,
  task,
  body,
  channel: `${recipient}--${sender}`,
  signed: true,
  flags,
});

let channels: Channel[] = [];
let failing = false;

class FakeApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(_method: string, path: string): Promise<T> {
    if (path.endsWith("/channels")) {
      if (failing) throw new ApiError(500, "channels are down");
      return structuredClone(channels) as T;
    }
    for (const [re, value] of FIXTURES) if (re.test(path.split("?")[0])) return structuredClone(value) as T;
    throw new Error(`no fixture for ${path}`);
  }
}

const settle = (ms = 60) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

const show = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <ChannelsPanel />
    </QueryClientProvider>,
  );

beforeEach(() => {
  setApi(new FakeApi());
  failing = false;
  channels = [
    {
      name: "dev--manager",
      count: 2,
      messages: [message("manager", "dev", "Build the login page", "2026-01-01T10:00:00Z", 7), message("dev", "manager", "Done", "2026-01-01T11:00:00Z", null, ["injection"])],
    },
    { name: "manager--qa", count: 1, messages: [message("manager", "qa", "Test it", "2026-01-01T12:00:00Z")] },
  ];
  useApp.setState({ slug: "demo", view: "channels", openTask: null });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("ChannelsView", () => {
  it("messages are a list with sender and time", async () => {
    show();
    await settle();
    const list = screen.getByRole("list", { name: "Messages in dev ↔ manager" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain("manager");
    expect(items[0].textContent).toContain("Build the login page");
    expect(items[0].querySelector("time")?.getAttribute("datetime")).toBe("2026-01-01T10:00:00Z");
    expect(within(items[1]).getByText(/injection/).textContent).toMatch(/Flagged/);
  });

  it("row actions include the item name", async () => {
    show();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Task 7" }));
    expect(useApp.getState().view).toBe("board");
    expect(useApp.getState().openTask).toBe(7);
  });

  it("conversations are buttons that arrow keys move between", async () => {
    show();
    await settle();
    const first = screen.getByRole("button", { name: /dev ↔ manager/ });
    const second = screen.getByRole("button", { name: /manager ↔ qa/ });
    expect(first.getAttribute("aria-current")).toBe("true");
    expect(second.tabIndex).toBe(-1);
    const user = userEvent.setup();
    first.focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(second);
    await user.keyboard("{Enter}");
    expect(second.getAttribute("aria-current")).toBe("true");
    expect(screen.getByText("Test it")).toBeTruthy();
  });

  it("no channels shows an empty state", async () => {
    channels = [];
    show();
    await settle();
    expect(screen.getByRole("heading", { level: 2, name: "No messages yet" })).toBeTruthy();
  });

  it("shows an alert with Try again when channels fail to load", async () => {
    failing = true;
    show();
    await settle(1500);
    expect(screen.getByRole("alert").textContent).toContain("Couldn't load channels");
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("channels has no axe violations", async () => {
    const { container } = renderView("channels");
    await settle();
    expect(await axeViolations(container)).toEqual([]);
  }, 30_000);
});
