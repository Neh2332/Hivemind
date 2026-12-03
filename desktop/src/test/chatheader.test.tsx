import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BannerStack } from "@/chat/BannerStack";
import { useChanges } from "@/chat/changes";
import { ChatHeader } from "@/chat/ChatHeader";
import { useDrafts } from "@/chat/drafts";
import { useChat } from "@/chat/store";
import type { ChatItem, ChatState } from "@/chat/types";
import { EMPTY_STATE } from "@/chat/types";
import { ApiError, setApi } from "@/lib/api";
import { on } from "@/lib/bus";
import { queryClient } from "@/lib/queries";
import { useToasts } from "@/lib/toast";
import { useApp } from "@/store";
import { axeViolations } from "./a11y";
import { chatSetup, FakeApi } from "./chatharness";

class HeaderApi extends FakeApi {
  usage: unknown = null;
  resume: unknown = {};
  renameError: string | null = null;
  gets: string[] = [];
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "GET") this.gets.push(path);
    if (method === "GET" && path.includes("/statusline?")) return { usage: this.usage } as T;
    if (method === "GET" && path.endsWith("/resume")) return this.resume as T;
    if (method === "POST" && this.renameError && path.endsWith("/chat/rename")) {
      this.posts.push({ path, body });
      throw new ApiError(409, this.renameError);
    }
    return super.request<T>(method, path, body);
  }
  last() {
    return this.posts[this.posts.length - 1];
  }
}

let api: HeaderApi;

const seed = (state: Partial<ChatState> = {}, items: ChatItem[] = []) =>
  act(() => {
    useChat.getState().snapshot("demo", { epoch: "e1", seq: 1, items, order: items.map((i) => i.id), state });
  });

const patch = (state: Partial<ChatState>, seq = 2) =>
  act(() => {
    useChat.getState().applyBatch("demo", [{ seq, type: "state", state }]);
  });

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

const header = async (state: Partial<ChatState> = {}, shells = 0, shellsShown = false) => {
  const view = render(<ChatHeader slug="demo" shells={shells} shellsShown={shellsShown} />);
  await seed(state);
  return view;
};

beforeEach(() => {
  chatSetup();
  api = new HeaderApi();
  setApi(api);
  useApp.setState({ slug: "demo", view: "chat", panelMode: "right" });
  useToasts.setState({ toasts: [] });
  localStorage.clear();
  useDrafts.setState({ drafts: {} });
  queryClient.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("chat header title and state", () => {
  it("shows New chat until the chat has a title, then the title", async () => {
    await header({ title: "" });
    expect(screen.getByText("New chat", { selector: ".chat-title" })).toBeTruthy();
    await patch({ title: "Fix the login bug" });
    expect(screen.getByText("Fix the login bug", { selector: ".chat-title" }).getAttribute("title")).toBe("Fix the login bug");
  });

  it("shows Connecting until synced, then the state word with its symbol", async () => {
    render(<ChatHeader slug="demo" shells={0} shellsShown={false} />);
    expect(screen.getByText("Connecting…")).toBeTruthy();
    await seed({ state: "idle" });
    expect(document.querySelector(".hv-status")?.textContent).toBe("○ Idle");
    await patch({ state: "starting" });
    expect(document.querySelector(".hv-status")?.textContent).toBe("◌ Starting Claude…");
    await patch({ state: "running", connected: true }, 3);
    expect(document.querySelector(".hv-status")?.textContent).toBe("● Working");
    await patch({ state: "waiting" }, 4);
    expect(document.querySelector(".hv-status")?.textContent).toBe("? Waiting for you");
    await patch({ state: "error" }, 5);
    expect(document.querySelector(".hv-status")?.textContent).toBe("✕ Error");
  });

  it("shows Stopped after Stop or a server Stopped notice and not after a user message that says stopped", async () => {
    render(<ChatHeader slug="demo" shells={0} shellsShown={false} />);
    await seed({ state: "idle", connected: false }, [{ id: "u1", kind: "user", text: "stopped by the door again" }]);
    expect(document.querySelector(".hv-status")?.textContent).toContain("Idle");
    act(() => useChat.getState().markStopped("demo"));
    expect(document.querySelector(".hv-status")?.textContent).toBe("■ Stopped");
    await seed({ state: "idle", connected: false }, [{ id: "n1", kind: "notice", level: "info", text: "Stopped." }]);
    expect(document.querySelector(".hv-status")?.textContent).toContain("Stopped");
  });

  it("counts the queued messages", async () => {
    await header({ state: "running", connected: true, queued: [{ id: "a", text: "one" }, { id: "b", text: "two" }] });
    expect(screen.getByText("2 queued")).toBeTruthy();
    await patch({ queued: [] });
    expect(screen.queryByText(/queued/)).toBeNull();
  });
});

describe("chat header buttons", () => {
  it("Chats, New chat and Shells emit their bus events and Restart Claude emits fresh false", async () => {
    const seen: string[] = [];
    const offs = [
      on("terminal:chats", () => void seen.push("chats")),
      on("terminal:restart", ({ fresh }) => void seen.push(`restart:${fresh}`)),
      on("terminal:drawer", () => void seen.push("drawer")),
    ];
    const user = userEvent.setup();
    await header({});
    await user.click(screen.getByRole("button", { name: "Chats" }));
    await user.click(screen.getByRole("button", { name: "New chat" }));
    await user.click(screen.getByRole("button", { name: "Shells" }));
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("menuitem", { name: "Restart Claude" }));
    expect(seen).toEqual(["chats", "restart:true", "drawer", "restart:false"]);
    offs.forEach((off) => off());
    expect(api.posts).toEqual([]);
  });

  it("every button has an accessible name and a tooltip", async () => {
    await header({}, 1);
    for (const name of ["Chats", "New chat", "Changes", "Shells (1)", "More"]) {
      const button = screen.getByRole("button", { name });
      expect(button.getAttribute("title"), name).toBeTruthy();
    }
  });

  it("Changes toggles the panel and exposes aria-pressed", async () => {
    const user = userEvent.setup();
    await header({});
    const button = screen.getByRole("button", { name: "Changes" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    await user.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(useChanges.getState().open.demo).toBe(true);
    await user.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("false");
  });

  it("Shells follows the drawer state and shows the shell count", async () => {
    const { rerender } = await header({}, 0, false);
    const button = screen.getByRole("button", { name: "Shells" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.querySelector(".term-count")).toBeNull();
    rerender(<ChatHeader slug="demo" shells={3} shellsShown />);
    const shown = screen.getByRole("button", { name: "Shells (3)" });
    expect(shown.getAttribute("aria-pressed")).toBe("true");
    expect(shown.textContent).toBe("3");
  });

  it("shows the panel position controls only when the section sits beside a page", async () => {
    useApp.setState({ view: "chat" });
    const { unmount } = await header({});
    expect(screen.queryByRole("radiogroup", { name: "Panel position" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Hide panel" })).toBeNull();
    unmount();
    useApp.setState({ view: "files", panelMode: "right" });
    await header({});
    const group = screen.getByRole("radiogroup", { name: "Panel position" });
    await userEvent.setup().click(within(group).getByRole("radio", { name: "Bottom" }));
    expect(useApp.getState().panelMode).toBe("bottom");
    await userEvent.setup().click(screen.getByRole("button", { name: "Hide panel" }));
    expect(useApp.getState().panelMode).toBe("hidden");
    expect(screen.getByRole("button", { name: "Maximize panel" }).title).toContain("Ctrl+Shift+M");
  });
});

describe("rename", () => {
  const openRename = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("menuitem", { name: "Rename chat" }));
    return screen.getByRole("dialog", { name: "Rename chat" });
  };

  it("opens a dialog with the current title and posts the trimmed new one, then returns focus to More", async () => {
    const user = userEvent.setup();
    await header({ title: "Old name" });
    const more = screen.getByRole("button", { name: "More" });
    const dialog = await openRename(user);
    const input = within(dialog).getByRole("textbox", { name: "Chat name" }) as HTMLInputElement;
    expect(input.value).toBe("Old name");
    expect(document.activeElement).toBe(input);
    await user.clear(input);
    await user.type(input, "  Plan the release  ");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(api.last()).toEqual({ path: "/api/ws/demo/chat/rename", body: { title: "Plan the release" } });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it("Enter saves", async () => {
    const user = userEvent.setup();
    await header({ title: "" });
    const dialog = await openRename(user);
    await user.type(within(dialog).getByRole("textbox", { name: "Chat name" }), "Quick{Enter}");
    expect(api.last()?.body).toEqual({ title: "Quick" });
  });

  it("refuses an empty name and a name over 80 characters without posting", async () => {
    const user = userEvent.setup();
    await header({ title: "Keep" });
    const dialog = await openRename(user);
    const input = within(dialog).getByRole("textbox", { name: "Chat name" }) as HTMLInputElement;
    await user.clear(input);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(within(dialog).getByRole("alert").textContent).toContain("Enter a name");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(input, { target: { value: "x".repeat(81) } });
    expect(within(dialog).queryByRole("alert")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(within(dialog).getByRole("alert").textContent).toContain("80 characters");
    expect(api.posts).toEqual([]);
    fireEvent.change(input, { target: { value: "x".repeat(80) } });
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(api.last()?.body).toEqual({ title: "x".repeat(80) });
  });

  it("removes control characters before the length check", async () => {
    const user = userEvent.setup();
    await header({ title: "" });
    const dialog = await openRename(user);
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Chat name" }), { target: { value: "a\u0007b\u0000c" } });
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(api.last()?.body).toEqual({ title: "abc" });
  });

  it("keeps the dialog open and shows the server's reason when the rename fails", async () => {
    api.renameError = "Hivemind could not save the title.";
    const user = userEvent.setup();
    await header({ title: "Keep" });
    const dialog = await openRename(user);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(within(dialog).getByRole("alert").textContent).toBe("Hivemind could not save the title.");
    expect(screen.getByRole("dialog", { name: "Rename chat" })).toBeTruthy();
  });

  it("Cancel and Escape close it, post nothing and return focus to More", async () => {
    const user = userEvent.setup();
    await header({ title: "Keep" });
    const more = screen.getByRole("button", { name: "More" });
    const dialog = await openRename(user);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(more);
    await openRename(user);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(more);
    expect(api.posts).toEqual([]);
  });
});

describe("context meter", () => {
  const meter = () => screen.getByRole("meter", { name: "Context" });
  const used = (n: number) => ({ context: { used: n } });

  it("is absent until the chat reports context", async () => {
    await header({});
    expect(screen.queryByRole("meter", { name: "Context" })).toBeNull();
  });

  it("measures the used tokens against the default window and warns at 83 percent", async () => {
    await header(used(165_000));
    expect(meter().className).not.toContain("is-warn");
    expect(meter().getAttribute("aria-valuemax")).toBe("200000");
    expect(meter().getAttribute("aria-valuenow")).toBe("165000");
    expect(screen.getByText("165k / 200k")).toBeTruthy();
    await patch(used(166_000));
    expect(meter().className).toContain("is-warn");
    expect(screen.getByText("166k / 200k ! near the limit")).toBeTruthy();
    expect(meter().getAttribute("aria-valuetext")).toBe("166k of 200k tokens, near the limit");
  });

  it("uses the window size from the usage file when Claude reported one", async () => {
    api.usage = { v: 1, term: "aaaabbbbcccc", received_at: Date.now() / 1000, context_window: { context_window_size: 1_000_000 } };
    await header({ ...used(300_000), chat_id: "aaaabbbbcccc" });
    await settle();
    expect(meter().getAttribute("aria-valuemax")).toBe("1000000");
    expect(meter().className).not.toContain("is-warn");
    expect(api.gets).toContain("/api/ws/demo/statusline?term=aaaabbbbcccc");
  });
});

describe("usage bar in the header", () => {
  it("renders for this chat once the chat has an id, below the buttons", async () => {
    api.usage = { v: 1, term: "aaaabbbbcccc", received_at: Date.now() / 1000, model: { id: "claude-sonnet-5-5" }, rate_limits: { five_hour: { used_percentage: 42 } } };
    await header({ state: "idle", connected: false });
    expect(document.querySelector(".usage-bar")).toBeNull();
    await patch({ chat_id: "aaaabbbbcccc" });
    expect(await screen.findByText("claude-sonnet-5-5")).toBeTruthy();
    expect(screen.getByText(/42%/)).toBeTruthy();
    const bar = document.querySelector(".usage-bar")!;
    expect(document.querySelector(".term-bar")!.compareDocumentPosition(bar)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});

describe("banner stack", () => {
  const resumeArmed = (due: number) => ({ v: 1, state: "armed", due, on: true, reason: "", text: "", updated: "", resets_at: due });
  const stack = async (state: Partial<ChatState>, slug = "demo") => {
    const view = render(<BannerStack slug={slug} state={{ ...EMPTY_STATE, ...state }} returnFocus={() => {}} />);
    await settle();
    return view;
  };
  const all: Partial<ChatState> = {
    state: "error",
    error: "Claude crashed",
    force_stop: true,
    billing: { kind: "extra_usage", text: "This turn used extra usage." },
    restart_after_turn: true,
    mode: "bypassPermissions",
  };

  it("renders nothing without a banner", async () => {
    const { container } = await stack({ state: "idle" });
    expect(container.textContent).toBe("");
  });

  it("orders error, billing, usage limit and restart, and caps the list at three with an N more toggle", async () => {
    api.resume = resumeArmed(Math.floor(Date.now() / 1000) + 3600);
    await stack(all);
    const texts = () => [...document.querySelectorAll(".chat-banner")].map((b) => b.textContent ?? "");
    expect(texts()).toHaveLength(3);
    expect(texts()[0]).toContain("Claude crashed");
    expect(texts()[1]).toContain("This turn used extra usage.");
    expect(texts()[2]).toContain("Usage limit reached. Claude continues at");
    const more = screen.getByRole("button", { name: "1 more" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(/Claude restarts after this turn/)).toBeNull();
    await userEvent.setup().click(more);
    expect(texts()).toHaveLength(4);
    expect(texts()[3]).toContain("Claude restarts after this turn to switch to Bypass mode.");
    expect(screen.getByRole("button", { name: "Show fewer" }).getAttribute("aria-expanded")).toBe("true");
    await userEvent.setup().click(screen.getByRole("button", { name: "Show fewer" }));
    expect(texts()).toHaveLength(3);
  });

  it("gives every banner a word and a symbol, role alert for the error and status for the rest", async () => {
    api.resume = resumeArmed(Math.floor(Date.now() / 1000) + 3600);
    await stack(all);
    await userEvent.setup().click(screen.getByRole("button", { name: "1 more" }));
    const banners = [...document.querySelectorAll(".chat-banner")];
    expect(banners.map((b) => b.getAttribute("role"))).toEqual(["alert", "status", "status", "status"]);
    expect(banners.map((b) => b.querySelector(".chat-notice-word")?.textContent)).toEqual(["Error:", "Warning:", "Notice:", "Notice:"]);
    for (const b of banners) expect(b.querySelector("[aria-hidden='true']")?.textContent).toMatch(/\S/);
  });

  it("the error banner uses the refused text and offers Retry, and Force stop only when the server allows it", async () => {
    const { unmount } = await stack({ state: "error", refused: "ANTHROPIC_API_KEY is set.", force_stop: false });
    expect(screen.getByRole("alert").textContent).toContain("ANTHROPIC_API_KEY is set.");
    expect(screen.queryByRole("button", { name: "Force stop" })).toBeNull();
    unmount();
    await stack({ state: "error", force_stop: true });
    expect(screen.getByRole("alert").textContent).toContain("Claude stopped with an error.");
    expect(screen.getByRole("button", { name: "Force stop" })).toBeTruthy();
  });

  it("Retry posts chat/retry and Force stop posts a forced interrupt", async () => {
    await stack({ state: "error", error: "Claude crashed", force_stop: true });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Retry" })));
    expect(api.last()).toEqual({ path: "/api/ws/demo/chat/retry", body: {} });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Force stop" })));
    expect(api.last()).toEqual({ path: "/api/ws/demo/chat/interrupt", body: { force: true } });
  });

  it("toasts when Retry is refused", async () => {
    api.request = (async (method: string) => {
      if (method === "POST") throw new ApiError(409, "A finding remains.");
      return {};
    }) as typeof api.request;
    await stack({ state: "error", error: "x" });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Retry" })));
    expect(useToasts.getState().toasts[0]).toMatchObject({ kind: "error", title: "Couldn't restart Claude", body: "A finding remains." });
  });

  it("shows the usage limit banner only while a continue is scheduled and Cancel calls the resume cancel route", async () => {
    api.resume = { ...resumeArmed(Math.floor(Date.now() / 1000) + 3600), state: "sent" };
    const first = await stack({ state: "idle" });
    expect(document.querySelector(".chat-banner")).toBeNull();
    first.unmount();
    queryClient.clear();
    api.resume = { ...resumeArmed(Math.floor(Date.now() / 1000) + 3600), on: false };
    const second = await stack({ state: "idle" });
    expect(document.querySelector(".chat-banner")).toBeNull();
    second.unmount();
    queryClient.clear();
    api.resume = resumeArmed(Math.floor(Date.now() / 1000) + 3600);
    await stack({ state: "idle" });
    const banner = document.querySelector(".chat-banner")!;
    expect(banner.textContent).toMatch(/Usage limit reached\. Claude continues at \d/);
    await act(async () => void fireEvent.click(within(banner as HTMLElement).getByRole("button", { name: "Cancel" })));
    expect(api.last()?.path).toBe("/api/ws/demo/resume/cancel");
  });

  it("says Claude continues in a moment once the scheduled time has passed", async () => {
    api.resume = resumeArmed(Math.floor(Date.now() / 1000) - 5);
    await stack({ state: "idle" });
    expect(document.querySelector(".chat-banner")?.textContent).toContain("Usage limit reached. Claude continues in a moment.");
  });

  it("shows the restart banner while restart_after_turn is set and drops it when it clears", async () => {
    const { rerender } = await stack({ state: "running", restart_after_turn: true, mode: "bypassPermissions" });
    const banner = screen.getByRole("status");
    expect(banner.textContent).toContain("Claude restarts after this turn to switch to Bypass mode.");
    rerender(<BannerStack slug="demo" state={{ ...EMPTY_STATE, state: "idle" }} returnFocus={() => {}} />);
    expect(screen.queryByText(/Claude restarts after this turn/)).toBeNull();
  });

  it("the billing banner's Dismiss posts billing-dismiss and returns focus", async () => {
    const focus = vi.fn();
    render(<BannerStack slug="demo" state={{ ...EMPTY_STATE, billing: { kind: "spend_limit", text: "Spend limit reached." } }} returnFocus={focus} />);
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("Spend limit reached.");
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Dismiss" })));
    expect(api.last()?.path).toBe("/api/ws/demo/chat/billing-dismiss");
    expect(focus).toHaveBeenCalled();
  });
});

describe("axe", () => {
  it("header with the menu, the rename dialog and the usage bar has no violations", async () => {
    api.usage = { v: 1, term: "aaaabbbbcccc", received_at: Date.now() / 1000, model: { id: "claude-sonnet-5-5" }, context_window: { used_percentage: 10 } };
    const user = userEvent.setup();
    const { container } = await header({ title: "A chat", chat_id: "aaaabbbbcccc", context: { used: 170_000 }, queued: [{ id: "a", text: "x" }] }, 2, true);
    await settle();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(screen.getByRole("button", { name: "More" }));
    expect(await axeViolations(container)).toEqual([]);
    await user.click(screen.getByRole("menuitem", { name: "Rename chat" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Chat name" }), { target: { value: "" } });
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await axeViolations(container)).toEqual([]);
  });

  it("the full banner stack has no violations", async () => {
    api.resume = { v: 1, state: "armed", due: Math.floor(Date.now() / 1000) + 3600, on: true, reason: "", text: "", updated: "", resets_at: 0 };
    const { container } = render(
      <BannerStack
        slug="demo"
        state={{ ...EMPTY_STATE, state: "error", error: "Claude crashed", force_stop: true, billing: { kind: "extra_usage", text: "Extra usage." }, restart_after_turn: true, mode: "bypassPermissions" }}
        returnFocus={() => {}}
      />,
    );
    await settle();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.setup().click(screen.getByRole("button", { name: "1 more" }));
    expect(await axeViolations(container)).toEqual([]);
  });
});
