import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalWatcher, alwaysLabel } from "@/components/ApprovalWatcher";
import { ApiClient, setApi } from "@/lib/api";
import { emit } from "@/lib/bus";
import { useChatClaims } from "@/lib/chat";
import { queryClient } from "@/lib/queries";
import { useToasts } from "@/lib/toast";
import type { Approval, TerminalInfo } from "@/lib/types";
import { useApp } from "@/store";
import { ChatApprovals } from "@/terminal/ChatApprovals";
import { ChatView } from "@/terminal/ChatView";
import { TerminalPanel } from "@/terminal/TerminalPanel";

const mocks = vi.hoisted(() => ({ chime: vi.fn(), notify: vi.fn(), exits: new Map<string, (code: number) => void>() }));

vi.mock("@/lib/chime", () => ({ playApproval: mocks.chime, playPromptFinished: vi.fn(), unlockAudio: vi.fn() }));
vi.mock("@/lib/notify", () => ({ notify: mocks.notify }));
vi.mock("@/terminal/XTermView", () => ({
  XTermView: (p: { sessionId: string; onExit: (code: number) => void }) => {
    mocks.exits.set(p.sessionId, p.onExit);
    return null;
  },
}));

const SESSION = "3c6d66d1-531d-4b1e-8117-a9001c12c568";
const PREFIX = "3c6d66d1";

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

const info = (id: string, kind: TerminalInfo["kind"] = "manager"): TerminalInfo => ({
  id,
  workspace: "demo",
  kind,
  title: kind === "manager" ? "Claude" : "Shell",
  argv: ["claude"],
  rows: 24,
  cols: 80,
  created: 0,
  alive: true,
  exit_code: null,
  error: "",
  remote_control: false,
});

const approval = (n: number, extra: Partial<Approval> = {}): Approval => ({
  id: `20260101T00000${n}-aaaaa${n}`,
  agent: "manager",
  tool: "Bash",
  detail: `rm -rf build${n}`,
  reason: "Claude Code is asking for permission.",
  summary: "Deletes files or folders.",
  risk: "high",
  task: null,
  session: PREFIX,
  ...extra,
});

const posts: { path: string; body: unknown }[] = [];
let served: Approval[] = [];

class FakeApi extends ApiClient {
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "POST") {
      posts.push({ path, body });
      const id = path.split("/").pop();
      served = served.filter((a) => a.id !== id);
      return { message: "Done." } as T;
    }
    if (path.endsWith("/terminals")) return [info("mgr")] as T;
    if (path.includes("/approvals")) return structuredClone(served) as T;
    return {} as T;
  }
}

const chatSock = () => [...FakeSocket.instances].reverse().find((s) => s.url.includes("/chat"));
const deliver = (msg: unknown) => act(() => chatSock()?.deliver(msg));
const live = (extra: Record<string, unknown> = {}) => ({ t: "state", state: "live", session_id: SESSION, busy: false, attention: null, reason: "", ...extra });
const flush = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const settle = (ms = 80) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const card = () => document.querySelector(".chat-approval");
const modal = () => screen.queryByRole("button", { name: "Later" });
const closedToasts = () => useToasts.getState().toasts.filter((t) => t.title === "An approval closed").length;
const cardButton = (name: string | RegExp) => within(card() as HTMLElement).getByRole("button", { name }) as HTMLButtonElement;
const box = () => screen.getByRole("textbox", { name: "Message Claude" }) as HTMLTextAreaElement;
const sendButton = () => screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
const noop = () => {};

function Harness({ visible = true, prefix }: { visible?: boolean; prefix?: string }) {
  return (
    <QueryClientProvider client={queryClient}>
      <ApprovalWatcher />
      {prefix === undefined ? <ChatView sid="mgr" slug="demo" visible={visible} onShowTerminal={noop} /> : <ChatApprovals slug="demo" prefix={prefix} />}
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  FakeSocket.instances = [];
  mocks.chime.mockClear();
  mocks.notify.mockClear();
  mocks.exits.clear();
  posts.length = 0;
  served = [];
  setApi(new FakeApi());
  useChatClaims.setState({ ids: {} });
  useToasts.setState({ toasts: [] });
  useApp.setState({ slug: "demo", approvalChime: true, panelMode: "right", claudeView: "chat" });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function openChat(visible = true) {
  const view = render(<Harness visible={visible} />);
  await flush(20);
  await deliver(live());
  await flush(20);
  return view;
}

describe("approval cards in the chat", () => {
  it("shows one card and no modal for an approval of the chat's session", async () => {
    served = [approval(1)];
    await openChat();
    expect(card()).toBeTruthy();
    expect(within(card() as HTMLElement).getByText("rm -rf build1")).toBeTruthy();
    expect(modal()).toBeNull();
    expect(document.querySelectorAll(".modal-backdrop")).toHaveLength(0);
  });

  it("titles the card with the number still waiting", async () => {
    served = [approval(1), approval(2), approval(3)];
    await openChat();
    expect(screen.getByText(/Approve this action\?\s+\(2 more waiting\)/)).toBeTruthy();
  });

  it("does not claim and keeps the modal when the chat is not visible", async () => {
    served = [approval(1)];
    await openChat(false);
    expect(card()).toBeNull();
    expect(modal()).toBeTruthy();
    expect(useChatClaims.getState().ids).toEqual({});
  });

  it("brings the modal back when the chat stops being visible or unmounts, then claims again", async () => {
    served = [approval(1)];
    const view = await openChat();
    expect(modal()).toBeNull();
    view.rerender(<Harness visible={false} />);
    await flush(10);
    expect(card()).toBeNull();
    expect(modal()).toBeTruthy();
    view.rerender(<Harness visible />);
    await flush(10);
    expect(card()).toBeTruthy();
    expect(modal()).toBeNull();
    view.unmount();
    expect(useChatClaims.getState().ids).toEqual({});
  });

  it("never claims an approval with no session or for another session", async () => {
    served = [approval(1, { session: undefined }), approval(2, { session: "ffffffff" })];
    await openChat();
    expect(card()).toBeNull();
    expect(useChatClaims.getState().ids).toEqual({});
    expect(modal()).toBeTruthy();
  });

  it("never claims anything while the chat's session id is empty", async () => {
    served = [approval(1, { session: "" }), approval(2)];
    render(<Harness />);
    await flush(20);
    expect(card()).toBeNull();
    expect(useChatClaims.getState().ids).toEqual({});
    expect(modal()).toBeTruthy();
    await deliver(live({ session_id: "" }));
    expect(card()).toBeNull();
    expect(useChatClaims.getState().ids).toEqual({});
  });

  it("keeps one owner's claims when another owner releases", async () => {
    served = [approval(1), approval(2, { session: "ffffffff" })];
    const view = render(
      <QueryClientProvider client={queryClient}>
        <ChatApprovals slug="demo" prefix={PREFIX} />
        <ChatApprovals slug="demo" prefix="ffffffff" />
      </QueryClientProvider>,
    );
    await flush(20);
    const ids = useChatClaims.getState().ids;
    expect(Object.keys(ids).sort()).toEqual([served[0].id, served[1].id].sort());
    expect(new Set(Object.values(ids)).size).toBe(2);
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <ChatApprovals slug="demo" prefix={PREFIX} />
      </QueryClientProvider>,
    );
    await flush(10);
    expect(Object.keys(useChatClaims.getState().ids)).toEqual([served[0].id]);
  });

  it("release and claim only touch the named owner", () => {
    const s = useChatClaims.getState();
    s.claim("a", ["x", "y"]);
    s.claim("b", ["z"]);
    s.claim("a", ["y"]);
    expect(useChatClaims.getState().ids).toEqual({ y: "a", z: "b" });
    s.release("a");
    expect(useChatClaims.getState().ids).toEqual({ z: "b" });
  });

  it("chimes and notifies once per approval, also when it moves from card to modal and back", async () => {
    served = [approval(1)];
    const view = await openChat();
    expect(mocks.chime).toHaveBeenCalledTimes(1);
    expect(mocks.notify).toHaveBeenCalledTimes(1);
    view.rerender(<Harness visible={false} />);
    await flush(10);
    view.rerender(<Harness visible />);
    await flush(10);
    expect(mocks.chime).toHaveBeenCalledTimes(1);
    expect(mocks.notify).toHaveBeenCalledTimes(1);
    served = [approval(1), approval(2)];
    await queryClient.invalidateQueries({ queryKey: ["approvals", "demo"] });
    await flush(10);
    expect(mocks.chime).toHaveBeenCalledTimes(2);
    expect(mocks.notify).toHaveBeenCalledTimes(2);
  });

  it("ignores clicks for 1,000 ms, then posts once on a double click", async () => {
    served = [approval(1)];
    await openChat();
    expect(cardButton("Approve").disabled).toBe(true);
    fireEvent.click(cardButton("Approve"));
    await flush(900);
    fireEvent.click(cardButton("Approve"));
    expect(posts).toEqual([]);
    await flush(100);
    expect(cardButton("Approve").disabled).toBe(false);
    await act(async () => {
      fireEvent.click(cardButton("Approve"));
      fireEvent.click(cardButton("Approve"));
    });
    await flush(10);
    expect(posts).toHaveLength(1);
  });

  it("disables the next card for 1,000 ms after the first is answered", async () => {
    served = [approval(1), approval(2)];
    await openChat();
    await flush(1000);
    await act(async () => {
      fireEvent.click(cardButton("Approve"));
    });
    await flush(10);
    expect(posts).toHaveLength(1);
    expect(within(card() as HTMLElement).getByText("rm -rf build2")).toBeTruthy();
    expect(cardButton("Approve").disabled).toBe(true);
    expect(cardButton("Deny").disabled).toBe(true);
    fireEvent.click(cardButton("Approve"));
    expect(posts).toHaveLength(1);
    await flush(1000);
    expect(cardButton("Approve").disabled).toBe(false);
  });

  it("posts approve, reject and always from their own buttons only", async () => {
    const a = approval(1);
    for (const [name, decision, always] of [
      ["Approve", "approve", false],
      ["Deny", "reject", false],
      [alwaysLabel(a), "approve", true],
    ] as const) {
      served = [approval(1)];
      posts.length = 0;
      const view = await openChat();
      await flush(1000);
      expect(screen.getByRole("button", { name: alwaysLabel(a) }).textContent).toBe(alwaysLabel(a));
      await act(async () => {
        fireEvent.click(cardButton(name));
      });
      await flush(10);
      expect(posts).toEqual([{ path: `/api/ws/demo/approvals/${a.id}`, body: { decision, always } }]);
      view.unmount();
      queryClient.clear();
    }
  });

  it("does not answer on load or on a timer", async () => {
    served = [approval(1)];
    await openChat();
    await flush(10_000);
    expect(posts).toEqual([]);
  });

  it("answers nothing on y or n while only claimed approvals exist", async () => {
    served = [approval(1)];
    await openChat();
    await flush(1500);
    for (const key of ["y", "n"]) {
      fireEvent.keyDown(window, { key });
      fireEvent.keyDown(cardButton("Approve"), { key });
      fireEvent.keyDown(document.body, { key });
    }
    await flush(10);
    expect(posts).toEqual([]);
  });

  it("answers nothing when y is typed in the composer while the modal shows another approval", async () => {
    served = [approval(1, { session: "ffffffff" })];
    await openChat();
    expect(modal()).toBeTruthy();
    await flush(1500);
    box().focus();
    fireEvent.keyDown(box(), { key: "y" });
    await flush(10);
    expect(posts).toEqual([]);
  });

  it("shows An approval closed once when a card disappears without a click", async () => {
    served = [approval(1)];
    await openChat();
    served = [];
    await act(async () => {
      queryClient.setQueryData(["approvals", "demo"], []);
    });
    await flush(10);
    expect(card()).toBeNull();
    expect(closedToasts()).toBe(1);
  });

  it("shows no closed toast for a card that was answered with a click", async () => {
    served = [approval(1)];
    await openChat();
    await flush(1000);
    await act(async () => {
      fireEvent.click(cardButton("Approve"));
    });
    await flush(10);
    expect(closedToasts()).toBe(0);
  });
});

describe("attention next to a card", () => {
  const permission = { type: "permission_prompt", message: "Claude needs your permission", ts: "2026-11-17T10:00:00Z" };
  const elicitation = { type: "elicitation_dialog", message: "Pick one", ts: "2026-11-17T10:00:00Z" };
  const banner = () => document.querySelector(".chat-attention");

  const note = () => document.querySelector(".composer-note");

  it("hides the banner but keeps the composer locked for permission_prompt while a card shows", async () => {
    served = [approval(1)];
    await openChat();
    await deliver(live({ attention: permission }));
    expect(card()).toBeTruthy();
    expect(banner()).toBeNull();
    expect(note()?.textContent).toBe("Answer the approval card above first.");
    fireEvent.change(box(), { target: { value: "hello" } });
    expect(sendButton().disabled).toBe(true);
    await act(async () => {
      fireEvent.keyDown(box(), { key: "Enter" });
    });
    await flush(10);
    expect(posts).toEqual([]);
  });

  it("stays quiet after the card is answered while the same attention lingers, and shows a newer attention again", async () => {
    served = [approval(1)];
    await openChat();
    await deliver(live({ attention: permission }));
    await flush(1000);
    await act(async () => {
      fireEvent.click(cardButton("Approve"));
    });
    await flush(10);
    expect(card()).toBeNull();
    expect(banner()).toBeNull();
    expect(note()).toBeNull();
    fireEvent.change(box(), { target: { value: "hello" } });
    expect(sendButton().disabled).toBe(false);
    await deliver(live({ attention: { ...permission } }));
    expect(banner()).toBeNull();
    expect(sendButton().disabled).toBe(false);
    await deliver(live({ attention: { ...permission, ts: "2026-11-17T10:05:00Z" } }));
    expect(banner()).toBeTruthy();
    expect(note()?.textContent).toContain("Open terminal");
    expect(sendButton().disabled).toBe(true);
  });

  it("keeps the banner and the disabled composer for elicitation_dialog", async () => {
    served = [approval(1)];
    await openChat();
    await deliver(live({ attention: elicitation }));
    expect(card()).toBeTruthy();
    expect(banner()).toBeTruthy();
    expect(document.querySelector(".composer-note")).toBeTruthy();
    fireEvent.change(box(), { target: { value: "hello" } });
    expect(sendButton().disabled).toBe(true);
  });

  it("keeps the banner for permission_prompt when no card shows", async () => {
    served = [];
    await openChat();
    await deliver(live({ attention: permission }));
    expect(banner()).toBeTruthy();
    expect(document.querySelector(".composer-note")).toBeTruthy();
  });
});

describe("approvals in the terminal panel", () => {
  const panel = async (visible = true) => {
    vi.useRealTimers();
    render(
      <QueryClientProvider client={queryClient}>
        <ApprovalWatcher />
        <TerminalPanel slug="demo" visible={visible} />
      </QueryClientProvider>,
    );
    await settle();
    await deliver(live());
    await settle();
  };

  beforeEach(() => {
    served = [approval(1)];
  });

  it("shows a card when the manager's chat is on screen", async () => {
    await panel();
    expect(card()).toBeTruthy();
    expect(modal()).toBeNull();
  });

  it("shows the modal when the panel is hidden", async () => {
    await panel(false);
    expect(card()).toBeNull();
    expect(modal()).toBeTruthy();
  });

  it("shows the modal when a shell tab is active", async () => {
    await panel();
    await act(async () => emit("terminal:attach", info("sh1", "shell")));
    await settle();
    expect(card()).toBeNull();
    expect(modal()).toBeTruthy();
    expect(useChatClaims.getState().ids).toEqual({});
  });

  it("shows the modal when the Terminal view is chosen", async () => {
    useApp.setState({ claudeView: "terminal" });
    await panel();
    expect(card()).toBeNull();
    expect(modal()).toBeTruthy();
  });

  it("shows the modal when the manager tab has exited", async () => {
    await panel();
    expect(card()).toBeTruthy();
    await act(async () => mocks.exits.get("mgr")?.(1));
    await settle();
    expect(card()).toBeNull();
    expect(modal()).toBeTruthy();
    expect(useChatClaims.getState().ids).toEqual({});
  });
});
