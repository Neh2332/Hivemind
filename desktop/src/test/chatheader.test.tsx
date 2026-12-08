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
  overview: unknown = { workspace: { name: "Hive" }, branch: "main" };
  resume: unknown = {};
  renameError: string | null = null;
  gets: string[] = [];
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "GET") this.gets.push(path);
    if (method === "GET" && path.includes("/statusline?")) return { usage: this.usage } as T;
    if (method === "GET" && path.endsWith("/resume")) return this.resume as T;
    if (method === "GET" && path.endsWith("/overview")) return this.overview as T;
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
  await settle();
  return view;
};

const sub = () => document.querySelector(".chat-sub")!;
const dot = () => document.querySelector(".chat-dot")!;
const ring = () => screen.getByTitle("5-hour limit and usage");
const ringText = () => document.querySelector(".chat-ring-text")!.textContent;
const agentItem = (id: string): ChatItem => ({ id, kind: "tool", tool: { name: "Agent", status: "running", input: { description: "Dig" } } });

beforeEach(() => {
  chatSetup();
  api = new HeaderApi();
  setApi(api);
  useApp.setState({ slug: "demo", view: "chat", panelMode: "right", sessionPanel: true });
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

  it("subtitle reads project · branch · Idle with a grey dot", async () => {
    await header({ state: "idle" });
    expect(sub().textContent).toBe("Hive · main · Idle");
    expect(dot().className).toBe("chat-dot is-idle");
    expect(dot().getAttribute("aria-hidden")).toBe("true");
  });

  it("falls back to the slug and drops an empty branch", async () => {
    api.overview = { workspace: { name: "" }, branch: "" };
    await header({ state: "idle" });
    expect(sub().textContent).toBe("demo · Idle");
  });

  it("running shows '1 agent working' and a pulsing dot", async () => {
    await header({ state: "running", connected: true });
    expect(sub().textContent).toBe("Hive · main · 1 agent working");
    expect(dot().className).toContain("is-working");
    expect(dot().className).toContain("hm-pulse");
  });

  it("a running subagent makes it '2 agents working'", async () => {
    render(<ChatHeader slug="demo" shells={0} shellsShown={false} />);
    act(() => {
      const items = [agentItem("a1")];
      useChat.getState().snapshot("demo", { epoch: "e1", seq: 1, items, order: ["a1"], state: { state: "running", connected: true } });
    });
    await settle();
    expect(sub().textContent).toContain("2 agents working");
  });

  it("shows Connecting until synced, then the state words", async () => {
    render(<ChatHeader slug="demo" shells={0} shellsShown={false} />);
    expect(screen.getByText("Connecting…")).toBeTruthy();
    await seed({ state: "idle" });
    await settle();
    const word = () => document.querySelector(".hv-status")?.textContent;
    expect(word()).toBe("Idle");
    await patch({ state: "starting" });
    expect(word()).toBe("Starting Claude…");
    expect(dot().className).toContain("hm-pulse");
    await patch({ state: "waiting" }, 3);
    expect(word()).toBe("Waiting for you");
    expect(dot().className).toBe("chat-dot is-waiting");
    await patch({ state: "error" }, 4);
    expect(word()).toBe("Error");
    expect(dot().className).toBe("chat-dot is-fail");
  });

  it("shows Stopped after Stop or a server Stopped notice and not after a user message that says stopped", async () => {
    render(<ChatHeader slug="demo" shells={0} shellsShown={false} />);
    await seed({ state: "idle", connected: false }, [{ id: "u1", kind: "user", text: "stopped by the door again" }]);
    expect(document.querySelector(".hv-status")?.textContent).toBe("Idle");
    act(() => useChat.getState().markStopped("demo"));
    expect(document.querySelector(".hv-status")?.textContent).toBe("Stopped");
    await seed({ state: "idle", connected: false }, [{ id: "n1", kind: "notice", level: "info", text: "Stopped." }]);
    expect(document.querySelector(".hv-status")?.textContent).toBe("Stopped");
  });

  it("queued count joins the subtitle", async () => {
    await header({ state: "running", connected: true, queued: [{ id: "a", text: "one" }, { id: "b", text: "two" }] });
    expect(sub().textContent).toContain(" · 2 queued");
    await patch({ queued: [] });
    expect(screen.queryByText(/queued/)).toBeNull();
  });
});

describe("chat header buttons", () => {
  const items = () => within(screen.getByRole("menu")).getAllByRole("menuitem").map((el) => el.textContent);

  it("Chats and New chat emit their bus events and Restart Claude emits fresh false", async () => {
    const seen: string[] = [];
    const offs = [on("terminal:chats", () => void seen.push("chats")), on("terminal:restart", ({ fresh }) => void seen.push(`restart:${fresh}`))];
    const user = userEvent.setup();
    await header({});
    await user.click(screen.getByRole("button", { name: "Chats" }));
    await user.click(screen.getByRole("button", { name: "New chat" }));
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("menuitem", { name: "Restart Claude" }));
    expect(seen).toEqual(["chats", "restart:true", "restart:false"]);
    offs.forEach((off) => off());
    expect(api.posts).toEqual([]);
  });

  it("icon buttons have tooltips naming their keys", async () => {
    await header({});
    expect(screen.getByRole("button", { name: "Chats" }).title).toContain("Ctrl+Shift+H");
    for (const name of ["New chat", "Session panel", "More"]) expect(screen.getByRole("button", { name }).getAttribute("title"), name).toBeTruthy();
    expect(ring().getAttribute("title")).toBe("5-hour limit and usage");
  });

  it("Model: Sonnet chip opens the model menu below and Escape returns focus", async () => {
    const user = userEvent.setup();
    await header({ model: "sonnet" });
    const chip = screen.getByRole("button", { name: "Model: Sonnet" });
    expect(chip.className).toContain("chat-model-chip");
    await user.click(chip);
    const menu = screen.getByRole("menu");
    expect(menu.style.top).not.toBe("");
    expect(menu.style.bottom).toBe("");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(chip);
  });

  it("session panel toggle reflects and flips the store, aria-pressed", async () => {
    const user = userEvent.setup();
    await header({});
    const toggle = screen.getByRole("button", { name: "Session panel" });
    expect(toggle.className).toContain("chat-panel-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await user.click(toggle);
    expect(useApp.getState().sessionPanel).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await user.click(toggle);
    expect(useApp.getState().sessionPanel).toBe(true);
  });

  it("toggle is absent when docked", async () => {
    useApp.setState({ view: "files" });
    await header({});
    expect(screen.queryByRole("button", { name: "Session panel" })).toBeNull();
  });

  it("More holds Rename chat, Restart Claude, Show changes, Show shells (2)", async () => {
    await header({}, 2, false);
    await userEvent.setup().click(screen.getByRole("button", { name: "More" }));
    expect(items()).toEqual(["Rename chat", "Restart Claude", "Show changes", "Show shells (2)"]);
  });

  it("Show changes toggles the changes store", async () => {
    const user = userEvent.setup();
    await header({});
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("menuitem", { name: "Show changes" }));
    expect(useChanges.getState().open.demo).toBe(true);
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("menuitem", { name: "Hide changes" }));
    expect(useChanges.getState().open.demo).toBe(false);
  });

  it("Show shells emits terminal:drawer and reads Hide shells while the drawer is open", async () => {
    const seen: string[] = [];
    const off = on("terminal:drawer", () => void seen.push("drawer"));
    const user = userEvent.setup();
    const { rerender } = await header({}, 2, false);
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("menuitem", { name: "Show shells (2)" }));
    expect(seen).toEqual(["drawer"]);
    rerender(<ChatHeader slug="demo" shells={2} shellsShown />);
    await user.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("menuitem", { name: "Hide shells" })).toBeTruthy();
    off();
  });

  it("docked More adds the panel position, Maximize panel and Hide panel items, which set panelMode", async () => {
    const user = userEvent.setup();
    useApp.setState({ view: "files", panelMode: "right" });
    await header({});
    await user.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("menuitemradio", { name: "Panel on the right" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("menuitemradio", { name: "Panel at the bottom" }).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("menuitem", { name: /Maximize panel/ }).textContent).toContain("Ctrl+Shift+M");
    expect(screen.getByRole("menuitem", { name: /Hide panel/ }).textContent).toContain("Ctrl+J");
    await user.click(screen.getByRole("menuitemradio", { name: "Panel at the bottom" }));
    expect(useApp.getState().panelMode).toBe("bottom");
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("menuitem", { name: /Hide panel/ }));
    expect(useApp.getState().panelMode).toBe("hidden");
  });

  it("no docked items in chat view", async () => {
    await header({});
    await userEvent.setup().click(screen.getByRole("button", { name: "More" }));
    expect(screen.queryByRole("menuitemradio")).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /panel/i })).toBeNull();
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

describe("context ring", () => {
  const used = (n: number) => ({ context: { used: n } });
  const dialog = () => screen.queryByRole("dialog", { name: "Usage" });

  const limit = (pct: number, resets_at?: number) => {
    api.usage = { v: 1, term: "aaaabbbbcccc", received_at: Date.now() / 1000, rate_limits: { five_hour: { used_percentage: pct, resets_at } } };
  };

  it("starts empty and fills with the 5-hour limit used", async () => {
    limit(12.4);
    await header({ chat_id: "aaaabbbbcccc" });
    await settle();
    expect(ringText()).toBe("12% of 5-hour limit used");
    expect((document.querySelector(".chat-ring") as HTMLElement).style.getPropertyValue("--pct")).toBe("12%");
    expect(document.querySelector(".chat-ring-text")!.className).not.toContain("is-warn");
    expect(api.gets).toContain("/api/ws/demo/statusline?term=aaaabbbbcccc");
  });

  it("warns from 80% of the 5-hour limit", async () => {
    limit(85);
    await header({ chat_id: "aaaabbbbcccc" });
    await settle();
    expect(ringText()).toBe("85% of 5-hour limit used · almost out");
    expect(document.querySelector(".chat-ring-text")!.className).toContain("is-warn");
  });

  it("says when the 5-hour limit is reached", async () => {
    limit(100);
    await header({ chat_id: "aaaabbbbcccc" });
    await settle();
    expect(ringText()).toBe("100% of 5-hour limit used · limit reached");
  });

  it("a window that already reset reads as empty", async () => {
    limit(90, Date.now() / 1000 - 60);
    await header({ chat_id: "aaaabbbbcccc" });
    await settle();
    expect(ringText()).toBe("0% of 5-hour limit used");
  });

  it("unknown usage reads '5-hour limit after first reply'", async () => {
    await header(used(82_000));
    expect(ringText()).toBe("5-hour limit after first reply");
    expect((document.querySelector(".chat-ring") as HTMLElement).style.getPropertyValue("--pct")).toBe("0%");
  });

  it("toggles a Usage dialog with aria-expanded and aria-controls", async () => {
    const user = userEvent.setup();
    await header(used(82_000));
    expect(ring().getAttribute("aria-expanded")).toBe("false");
    expect(ring().getAttribute("aria-haspopup")).toBe("dialog");
    expect(dialog()).toBeNull();
    await user.click(ring());
    expect(ring().getAttribute("aria-expanded")).toBe("true");
    expect(dialog()!.id).toBe(ring().getAttribute("aria-controls"));
    expect(document.activeElement).toBe(dialog());
    await user.click(ring());
    expect(dialog()).toBeNull();
    expect(ring().getAttribute("aria-expanded")).toBe("false");
  });

  it("Usage dialog holds the Context meter with 165k/200k", async () => {
    await header(used(165_000));
    await userEvent.setup().click(ring());
    const meter = within(dialog()!).getByRole("meter", { name: "Context" });
    expect(meter.getAttribute("aria-valuemax")).toBe("200000");
    expect(meter.getAttribute("aria-valuenow")).toBe("165000");
    expect(within(dialog()!).getByText("165k / 200k")).toBeTruthy();
  });

  it("the dialog shows the hint without a chat id and the usage details with one", async () => {
    const user = userEvent.setup();
    const { unmount } = await header(used(82_000));
    await user.click(ring());
    expect(within(dialog()!).getByText("Usage shows here after Claude's first reply")).toBeTruthy();
    unmount();
    api.usage = { v: 1, term: "aaaabbbbcccc", received_at: Date.now() / 1000, rate_limits: { five_hour: { used_percentage: 42 } } };
    await header({ ...used(82_000), chat_id: "aaaabbbbcccc" });
    await user.click(ring());
    await settle();
    expect(within(dialog()!).getByRole("meter", { name: "5h" })).toBeTruthy();
  });

  it("Escape closes the dialog and focus returns to the ring", async () => {
    const user = userEvent.setup();
    await header(used(82_000));
    await user.click(ring());
    await user.keyboard("{Escape}");
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(ring());
  });

  it("outside click closes the dialog", async () => {
    const user = userEvent.setup();
    await header(used(82_000));
    await user.click(ring());
    fireEvent.mouseDown(document.body);
    expect(dialog()).toBeNull();
    await user.click(ring());
    fireEvent.mouseDown(dialog()!);
    expect(dialog()).not.toBeNull();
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
  it("axe passes with the popover closed and open", async () => {
    api.usage = { v: 1, term: "aaaabbbbcccc", received_at: Date.now() / 1000, model: { id: "claude-sonnet-5-5" }, rate_limits: { five_hour: { used_percentage: 42 } } };
    const user = userEvent.setup();
    const { container } = await header({ title: "A chat", chat_id: "aaaabbbbcccc", context: { used: 170_000 }, queued: [{ id: "a", text: "x" }] }, 2, true);
    await settle();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(screen.getByTitle("5-hour limit and usage"));
    await settle();
    expect(await axeViolations(container)).toEqual([]);
    await user.keyboard("{Escape}");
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
