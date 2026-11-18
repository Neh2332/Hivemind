import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError, setApi } from "@/lib/api";
import { emit, on } from "@/lib/bus";
import { type ChatItem, type PatchHunk, useChatReview } from "@/lib/chat";
import { useDialogs } from "@/lib/dialogs";
import { useToasts } from "@/lib/toast";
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

const REJECT = "/api/terminals/s1/chat/reject-hunk";

class FakeApi extends ApiClient {
  posts: { path: string; body: unknown }[] = [];
  failWith: ApiError | null = null;
  gate: Promise<void> | null = null;
  reply = { ok: true, path: "src/a.py", line: 12 };
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "POST") {
      this.posts.push({ path, body });
      if (path === REJECT) {
        if (this.gate) await this.gate;
        if (this.failWith) throw this.failWith;
        return this.reply as T;
      }
    }
    return {} as T;
  }
}

let fake: FakeApi;

const hunk = (old: string, next: string, at = 1): PatchHunk => ({ old_start: at, old_lines: 1, new_start: at, new_lines: 1, lines: [`-${old}`, `+${next}`] });

const edit = (id: string, path: string, hunks: PatchHunk[], extra: Partial<NonNullable<ChatItem["tool"]>> = {}, item: Partial<ChatItem> = {}): ChatItem => ({
  id,
  kind: "tool",
  ts: new Date().toISOString(),
  text: "",
  ...item,
  tool: { name: "Edit", detail: path, input: "", status: "done", output: "", path, created: false, hunks, test: null, command: "", ...extra },
});

const sock = () => FakeSocket.instances[0];
const deliver = (msg: unknown) => act(() => sock().deliver(msg));
const live = (extra: Record<string, unknown> = {}) => ({ t: "state", state: "live", session_id: "s", busy: false, attention: null, reason: "", ...extra });
const load = async (items: ChatItem[], state: Record<string, unknown> = {}) => {
  await deliver(live(state));
  await deliver({ t: "reset", items });
};
const settle = () => act(async () => void (await Promise.resolve()));
const openPanel = () => fireEvent.click(screen.getByRole("button", { name: /Changes loaded in this chat/ }));
const rejects = () => fake.posts.filter((p) => p.path === REJECT);
const answer = async (value: string | null) => {
  await act(async () => useDialogs.getState().confirm!.resolve(value));
  await settle();
  await settle();
};
const box = () => screen.getByRole("textbox", { name: "Message Claude" }) as HTMLTextAreaElement;

beforeEach(() => {
  fake = new FakeApi();
  setApi(fake);
  FakeSocket.instances = [];
  useToasts.setState({ toasts: [] });
  useDialogs.setState({ confirm: null });
  useChatReview.setState({ marks: {} });
  vi.stubGlobal("WebSocket", FakeSocket);
  render(<ChatView sid="s1" slug="demo" onShowTerminal={vi.fn()} />);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("changes panel", () => {
  it("is absent without changes and counts files from edit items", async () => {
    await load([edit("e0", "src/none.py", [], {}, {})]);
    expect(screen.queryByRole("button", { name: /Changes loaded in this chat/ })).toBeNull();
    await deliver({ t: "items", items: [edit("e1", "src/a.py", [hunk("a", "b")]), edit("e2", "src/a.py", [hunk("c", "d", 9)]), edit("e3", "src/b.py", [], { name: "Write", created: true })] });
    expect(screen.getByRole("button", { name: "Changes loaded in this chat (2 files)" })).toBeTruthy();
  });

  it("lists a created file as New file with no diff and no Reject", async () => {
    await load([edit("w1", "src/new.py", [], { name: "Write", created: true })]);
    openPanel();
    expect(screen.getByText("New file")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    expect(screen.getByText("src/new.py", { selector: ".chat-change-path" })).toBeTruthy();
  });

  it("notes truncated items and skips denied, error and running edits", async () => {
    await load([
      edit("e1", "src/a.py", [hunk("a", "b")], {}, { truncated: true }),
      edit("e2", "src/denied.py", [hunk("a", "b")], { status: "denied" }),
      edit("e3", "src/error.py", [hunk("a", "b")], { status: "error" }),
      edit("e4", "src/running.py", [hunk("a", "b")], { status: "running" }),
    ]);
    expect(screen.getByRole("button", { name: "Changes loaded in this chat (1 file)" })).toBeTruthy();
    openPanel();
    expect(screen.getByText("Some changes are not shown.")).toBeTruthy();
    expect(screen.queryByText("src/denied.py", { selector: ".chat-change-path" })).toBeNull();
    expect(screen.queryByText("src/error.py", { selector: ".chat-change-path" })).toBeNull();
    expect(screen.queryByText("src/running.py", { selector: ".chat-change-path" })).toBeNull();
  });

  it("shows no truncation note when nothing is truncated and lists the newest edit first", async () => {
    await load([edit("e1", "src/a.py", [hunk("first", "x")]), edit("e2", "src/b.py", [hunk("other", "y")]), edit("e3", "src/a.py", [hunk("second", "z")])]);
    openPanel();
    expect(screen.queryByText("Some changes are not shown.")).toBeNull();
    const paths = Array.from(document.querySelectorAll(".chat-change-path")).map((n) => n.textContent);
    expect(paths).toEqual(["src/a.py", "src/b.py"]);
    const file = document.querySelector(".chat-change-file") as HTMLElement;
    const order = Array.from(file.querySelectorAll(".diff-text")).map((n) => n.textContent);
    expect(order.indexOf("second")).toBeLessThan(order.indexOf("first"));
  });

  it("marks a hunk accepted without any request", async () => {
    await load([edit("e1", "src/a.py", [hunk("a", "b")])]);
    openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(screen.getByText("✓ accepted")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    expect(fake.posts).toEqual([]);
    expect(useChatReview.getState().marks["e1:0"]).toBe("accepted");
  });
});

describe("reject", () => {
  const start = async (state: Record<string, unknown> = {}) => {
    await load([edit("e1", "C:\\work\\src\\a.py", [hunk("a", "b")])], state);
    openPanel();
  };

  it("asks first and posts nothing when cancelled", async () => {
    await start();
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    const req = useDialogs.getState().confirm!;
    expect(req.title).toBe("Undo this change in a.py?");
    expect(req.body).toBe("The file goes back to how it was before this edit. Undo later changes to this file first.");
    await answer(null);
    expect(rejects()).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Reject" })).toBeTruthy();
    expect(useToasts.getState().toasts).toHaveLength(0);
  });

  it("adds the busy warning while Claude is working", async () => {
    await start({ busy: true });
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(useDialogs.getState().confirm!.body).toContain("Claude is still working, so undoing now may clash with its next edit.");
    await answer(null);
  });

  it("posts once on confirm even after a double click, disables itself while running, then marks undone", async () => {
    let release = () => {};
    fake.gate = new Promise<void>((r) => (release = r));
    await start();
    const button = screen.getByRole("button", { name: "Reject" });
    fireEvent.click(button);
    fireEvent.click(button);
    await answer("ok");
    expect(rejects()).toEqual([{ path: REJECT, body: { tool_id: "e1", hunk: 0 } }]);
    const running = screen.getByRole("button", { name: "Undoing…" }) as HTMLButtonElement;
    expect(running.disabled).toBe(true);
    fireEvent.click(running);
    expect(rejects()).toHaveLength(1);
    await act(async () => release());
    await settle();
    expect(screen.getByText("↩ undone")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Undoing…" })).toBeNull();
    expect(rejects()).toHaveLength(1);
    expect(useChatReview.getState().marks["e1:0"]).toBe("undone");
  });

  it("shows the done toast and Tell Claude fills and focuses the composer, also when it has text", async () => {
    await start();
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await answer("ok");
    const toast = useToasts.getState().toasts[0];
    expect(toast.kind).toBe("success");
    expect(toast.title).toBe("Undid the change in src/a.py.");
    expect(toast.action?.label).toBe("Tell Claude");
    act(() => toast.action!.run());
    expect(box().value).toBe("I undid your change in src/a.py around line 12. ");
    expect(document.activeElement).toBe(box());
    fireEvent.change(box(), { target: { value: "keep going" } });
    act(() => toast.action!.run());
    expect(box().value).toBe("keep going\nI undid your change in src/a.py around line 12. ");
  });

  it("shows the server detail on a 409 and marks nothing", async () => {
    fake.failWith = new ApiError(409, "The file changed after Claude's edit, so this change no longer matches. Ask Claude to undo it.");
    await start();
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await answer("ok");
    const toast = useToasts.getState().toasts[0];
    expect(toast.kind).toBe("error");
    expect(toast.body).toBe("The file changed after Claude's edit, so this change no longer matches. Ask Claude to undo it.");
    expect(useChatReview.getState().marks).toEqual({});
    expect(screen.queryByText("↩ undone")).toBeNull();
    expect((screen.getByRole("button", { name: "Reject" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it.each([404, 413, 422])("shows the detail for a %i", async (status) => {
    fake.failWith = new ApiError(status, `detail ${status}`);
    await start();
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await answer("ok");
    expect(useToasts.getState().toasts[0].body).toBe(`detail ${status}`);
    expect(useChatReview.getState().marks).toEqual({});
  });

  it("can reject again after a failure", async () => {
    fake.failWith = new ApiError(409, "nope");
    await start();
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await answer("ok");
    fake.failWith = null;
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await answer("ok");
    expect(rejects()).toHaveLength(2);
    expect(screen.getByText("↩ undone")).toBeTruthy();
  });

  it("marks only the hunk it rejected when an edit has two hunks", async () => {
    await load([edit("e1", "src/a.py", [hunk("a", "b"), hunk("c", "d", 20)])]);
    openPanel();
    fireEvent.click(screen.getAllByRole("button", { name: "Reject" })[1]);
    await answer("ok");
    expect(rejects()).toEqual([{ path: REJECT, body: { tool_id: "e1", hunk: 1 } }]);
    expect(useChatReview.getState().marks).toEqual({ "e1:1": "undone" });
    expect(screen.getAllByRole("button", { name: "Reject" })).toHaveLength(1);
  });

  it("Tell Claude works while the composer is locked by attention", async () => {
    await start();
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await answer("ok");
    await deliver(live({ attention: { type: "elicitation_dialog", message: "x", ts: "2026-11-17T10:00:00Z" } }));
    act(() => useToasts.getState().toasts[0].action!.run());
    expect(box().value).toBe("I undid your change in src/a.py around line 12. ");
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("show in changes", () => {
  it("opens the panel and scrolls to that edit", async () => {
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scroll });
    await load([edit("e1", "src/a.py", [hunk("a", "b")]), edit("e2", "src/b.py", [hunk("c", "d")])]);
    expect(screen.queryByText("src/b.py", { selector: ".chat-change-path" })).toBeNull();
    const rows = Array.from(document.querySelectorAll(".chat-tool"));
    fireEvent.click(within(rows[1] as HTMLElement).getByRole("button", { name: "Show in Changes" }));
    const target = document.querySelector('[data-change="e2"]');
    expect(target).toBeTruthy();
    expect(scroll).toHaveBeenCalled();
    expect(scroll.mock.contexts.at(-1)).toBe(target);
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  });

  it("is offered only on rows that are listed as changes", async () => {
    await load([edit("e1", "src/a.py", [hunk("a", "b")]), edit("e2", "src/b.py", [hunk("a", "b")], { status: "denied" }), edit("e3", "src/c.py", [], { name: "Read" })]);
    expect(screen.getAllByRole("button", { name: "Show in Changes" })).toHaveLength(1);
  });

  it("works through the bus helper for the composer insert", () => {
    act(() => emit("composer:insert", { text: "hello " }));
    expect(box().value).toBe("hello ");
  });
});

describe("comment on a diff line", () => {
  const start = async () => {
    await load([edit("e1", "src/a.py", [hunk("old line", "new line", 7)])]);
    openPanel();
  };

  it("asks for a comment and inserts it into the composer with file, line and text", async () => {
    await start();
    fireEvent.click(screen.getByRole("button", { name: "Comment on line 7" }));
    expect(useDialogs.getState().confirm!.title).toBe("Comment on line 7");
    await answer("  rename this  ");
    expect(box().value).toBe("In src/a.py around line 7 (`new line`): rename this");
  });

  it("comments on a removed line with its old number and text", async () => {
    await start();
    fireEvent.click(screen.getByRole("button", { name: "Comment on removed line 7" }));
    await answer("why");
    expect(box().value).toBe("In src/a.py around line 7 (`old line`): why");
  });

  it("emits the chat view event and inserts nothing on cancel or an empty comment", async () => {
    const seen: unknown[] = [];
    const off = on("terminal:view", (p) => seen.push(p));
    await start();
    fireEvent.click(screen.getByRole("button", { name: "Comment on line 7" }));
    await answer(null);
    fireEvent.click(screen.getByRole("button", { name: "Comment on line 7" }));
    await answer("   ");
    expect(box().value).toBe("");
    expect(seen).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Comment on line 7" }));
    await answer("ok");
    expect(seen).toEqual([{ view: "chat" }]);
    off();
  });
});
