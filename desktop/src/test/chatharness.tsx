import { act } from "@testing-library/react";
import { vi } from "vitest";
import { useChanges } from "@/chat/changes";
import { useChat } from "@/chat/store";
import type { ChatEvent, ChatItem, ChatState } from "@/chat/types";
import { ApiClient, setApi } from "@/lib/api";
import { useFilesNav } from "@/lib/filesNav";

export class FakeSocket {
  static instances: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send() {}
  close() {}
  deliver(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

export class FakeApi extends ApiClient {
  posts: { path: string; body: unknown }[] = [];
  constructor() {
    super({ port: 1, token: "t" });
  }
  override async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (method === "POST") this.posts.push({ path, body });
    return {} as T;
  }
}

export let fake: FakeApi;
let frames: (() => void)[] = [];

export const runFrame = () =>
  act(() => {
    const cbs = frames;
    frames = [];
    cbs.forEach((cb) => cb());
  });

export const sock = () => FakeSocket.instances[FakeSocket.instances.length - 1];

export function chatSetup() {
  FakeSocket.instances = [];
  frames = [];
  fake = new FakeApi();
  setApi(fake);
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => frames.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => {
    frames = [];
  });
  useChat.getState().reset("demo");
  useChanges.setState({ open: {}, at: null });
  useFilesNav.setState({ path: null, line: null });
}

export const snapshot = (items: ChatItem[], state: Partial<ChatState> = {}) =>
  act(() => {
    sock().deliver({ t: "snapshot", epoch: "e1", seq: 1, items, order: items.map((i) => i.id), state });
    sock().deliver({ t: "synced" });
  });

export const live = (events: ChatEvent[]) => {
  act(() => events.forEach((e) => sock().deliver({ t: "event", ...e })));
  runFrame();
};

let n = 0;

export const tool = (name: string, tool: Partial<NonNullable<ChatItem["tool"]>> = {}, extra: Partial<ChatItem> = {}): ChatItem => ({
  id: `toolu_${String(++n).padStart(4, "0")}`,
  kind: "tool",
  ts: "2026-12-02T19:08:17Z",
  tool: { name, status: "done", ...tool },
  ...extra,
});

export const NOTES_HUNK = { old_start: 1, old_lines: 2, new_start: 1, new_lines: 3, lines: [" alpha", " beta", "+gamma"] };

export const editNotes = (extra: Partial<NonNullable<ChatItem["tool"]>> = {}): ChatItem =>
  tool("Edit", { detail: "notes.txt", path: "notes.txt", hunks: [NOTES_HUNK], input: { file_path: "notes.txt", old_string: "alpha\nbeta\n", new_string: "alpha\nbeta\ngamma\n" }, output: "The file notes.txt has been updated successfully.", ...extra });

export const pytestRun = (): ChatItem =>
  tool("Bash", {
    detail: "uv run --no-project --with pytest pytest -q test_demo.py",
    command: "uv run --no-project --with pytest pytest -q test_demo.py",
    output: "1 failed, 1 passed in 0.02s",
    test: { framework: "pytest", passed: 1, failed: 1, skipped: 0, errors: 0, line: "1 passed, 1 failed", failures: [{ name: "test_demo.py::test_two", path: "test_demo.py", line: 7 }] },
  });
