import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { filterCommands, slashQueryOf } from "@/lib/slash";
import { ChatView } from "@/terminal/ChatView";

class FakeSocket {
  static instances: FakeSocket[] = [];
  readyState = 1;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send() {}
  close() {
    this.readyState = 3;
  }
  deliver(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

const row = (name: string, description: string, source = "built-in", hint = "", aliases: string[] = []) => ({ name, description, hint, source, aliases });

const COMMANDS = [
  row("clear", "Clear the conversation", "built-in", "", ["reset", "new"]),
  row("resume", "Resume a conversation", "built-in", "", ["restore"]),
  row("compact", "Summarize the conversation"),
  row("config", "Open settings"),
  row("context", "Show context use"),
  row("copy", "Copy the last reply"),
  row("deploy-check", "Check the release", "project", "[env]"),
  row("recap", "Recap the session"),
];

class FakeApi extends ApiClient {
  posts: { path: string; body: unknown }[] = [];
  gets: string[] = [];
  fails = false;
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "GET" && path.endsWith("/commands")) {
      this.gets.push(path);
      if (this.fails) throw new ApiError(500, "boom");
      return { commands: COMMANDS, truncated: false } as T;
    }
    if (method === "POST") this.posts.push({ path, body });
    return {} as T;
  }
}

let fake: FakeApi;

const box = () => screen.getByRole("textbox", { name: "Message Claude" }) as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(box(), { key: k, ...init });
const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const inputs = () => fake.posts.filter((p) => p.path === "/api/terminals/s1/input");
const sent = () => inputs().map((p) => (p.body as { data: string }).data);
const names =() => within(screen.getByRole("listbox", { name: "Commands" })).getAllByRole("option").map((o) => o.textContent?.match(/^\/\S+/)?.[0]);

beforeEach(async () => {
  vi.useFakeTimers();
  queryClient.clear();
  fake = new FakeApi();
  setApi(fake);
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  render(<ChatView sid="s1" slug="demo" onShowTerminal={() => {}} />);
  await act(async () => FakeSocket.instances[0].deliver({ t: "state", state: "live", session_id: "s", busy: false, attention: null, reason: "" }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("slash picker", () => {
  it("typing /co lists the commands starting with co", async () => {
    type("/co");
    await settle();
    expect(names()).toEqual(["/compact", "/config", "/context", "/copy"]);
    expect(fake.gets).toEqual(["/api/claude/ws/demo/commands"]);
  });

  it("lists prefix matches before substring matches", async () => {
    type("/c");
    await settle();
    expect(names()).toEqual(["/clear", "/compact", "/config", "/context", "/copy", "/deploy-check", "/recap"]);
  });

  it("Enter inserts the highlighted command with a trailing space and does not send", async () => {
    type("/co");
    await settle();
    key("Enter");
    expect(box().value).toBe("/compact ");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(inputs()).toHaveLength(0);
  });

  it("arrow keys move the highlight and Tab picks", async () => {
    type("/co");
    await settle();
    key("ArrowDown");
    expect(screen.getAllByRole("option")[1].getAttribute("aria-selected")).toBe("true");
    key("ArrowUp");
    key("ArrowUp");
    key("Tab");
    expect(box().value).toBe("/copy ");
  });

  it("a click picks a command", async () => {
    type("/");
    await settle();
    fireEvent.click(screen.getByRole("option", { name: /^\/context/ }));
    expect(box().value).toBe("/context ");
  });

  it("Escape closes the list without inserting, and a following Enter sends", async () => {
    type("/co");
    await settle();
    key("Escape");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(box().value).toBe("/co");
    key("Enter");
    await settle();
    expect(sent()).toEqual(["/co", "\r"]);
  });

  it("sends a fully typed command on Enter and a command nothing matches", async () => {
    type("/compact");
    await settle();
    key("Enter");
    await settle();
    expect(sent()).toEqual(["/compact", "\r"]);
    type("/zzz");
    await settle();
    expect(screen.getByText("No commands match.")).toBeTruthy();
    key("Enter");
    await settle();
    expect(sent().slice(2)).toEqual(["/zzz", "\r"]);
  });

  it("does not open for text without a leading slash or once a space is typed", async () => {
    type("hello /co");
    await settle();
    expect(screen.queryByRole("listbox")).toBeNull();
    type("/compact now");
    await settle();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(fake.gets).toEqual([]);
  });

  it("the Commands button opens the full list and picking inserts at the caret", async () => {
    fireEvent.click(screen.getByRole("button", { name: "Commands" }));
    await settle();
    expect(screen.getByRole("button", { name: "Commands" }).getAttribute("title")).toBe("Commands (type /)");
    expect(names()).toHaveLength(COMMANDS.length);
    fireEvent.click(screen.getByRole("option", { name: /^\/clear/ }));
    expect(box().value).toBe("/clear ");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("the Commands button closes the list when it is open", async () => {
    const button = screen.getByRole("button", { name: "Commands" });
    fireEvent.click(button);
    await settle();
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.click(button);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("shows a project command with its source and hint", async () => {
    type("/dep");
    await settle();
    const option = screen.getByRole("option");
    expect(option.textContent).toContain("/deploy-check");
    expect(option.textContent).toContain("[env]");
    expect(option.textContent).toContain("Check the release");
    expect(option.textContent).toContain("(project)");
  });

  it("shows an error line when the commands cannot be loaded", async () => {
    fake.fails = true;
    type("/");
    await settle();
    expect(screen.getByText("Could not load commands.")).toBeTruthy();
  });

  it("keeps text after the caret when picking in the middle", async () => {
    type("/co");
    await settle();
    box().setSelectionRange(2, 2);
    key("Enter");
    expect(box().value).toBe("/compact o");
  });
});

describe("slash helpers", () => {
  it("slashQueryOf accepts a bare slash and a token and rejects spaces and newlines", () => {
    expect(slashQueryOf("/")).toBe("");
    expect(slashQueryOf("/co")).toBe("co");
    expect(slashQueryOf("/co x")).toBeNull();
    expect(slashQueryOf("/co\nx")).toBeNull();
    expect(slashQueryOf("x/co")).toBeNull();
  });

  it("filterCommands orders prefix before substring and is case-insensitive", () => {
    expect(filterCommands(COMMANDS, "CO").map((c) => c.name)).toEqual(["compact", "config", "context", "copy"]);
    expect(filterCommands(COMMANDS, "eck").map((c) => c.name)).toEqual(["deploy-check"]);
    expect(filterCommands(COMMANDS, "")).toBe(COMMANDS);
  });

  it("filterCommands matches aliases and lists each command once", () => {
    expect(filterCommands(COMMANDS, "rese").map((c) => c.name)).toEqual(["clear"]);
    expect(filterCommands(COMMANDS, "re").map((c) => c.name)).toEqual(["clear", "resume", "recap"]);
    expect(filterCommands(COMMANDS, "ew").map((c) => c.name)).toEqual(["clear"]);
  });

  it("P01 typing /res shows /resume and a command with aliases shows them", async () => {
    type("/res");
    await settle();
    expect(names()).toContain("/resume");
    expect(screen.getByRole("option", { name: /^\/clear/ }).textContent).toContain("also /reset, /new");
  });
});
