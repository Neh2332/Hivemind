import { useCallback, useEffect, useReducer, useRef } from "react";
import { create } from "zustand";
import { api } from "@/lib/api";

export type ChatKind = "user" | "assistant" | "tool" | "notice";
export type ToolStatus = "running" | "done" | "error" | "denied" | "interrupted";

export interface PatchHunk {
  old_start: number;
  old_lines: number;
  new_start: number;
  new_lines: number;
  lines: string[];
}

export interface TestSummary {
  framework: string;
  passed: number;
  failed: number;
  skipped: number;
  errors: number;
  line: string;
  failures: { name: string; path: string; line: number }[];
}

export interface ChatTool {
  name: string;
  detail: string;
  input: string;
  status: ToolStatus;
  output: string;
  path: string;
  created: boolean;
  hunks: PatchHunk[];
  test: TestSummary | null;
  command: string;
}

export interface ChatItem {
  id: string;
  kind: ChatKind;
  ts: string;
  text: string;
  truncated?: boolean;
  origin?: "typed" | "other";
  level?: "info" | "warn" | "error" | "output";
  tool?: ChatTool;
}

export interface ChatAttention {
  type: "permission_prompt" | "elicitation_dialog";
  message: string;
  ts: string;
}

export interface ChatConn {
  state: "waiting" | "live" | "unavailable";
  session_id: string;
  busy: boolean;
  attention: ChatAttention | null;
  reason: string;
}

export interface ChatStreamState {
  conn: ChatConn;
  items: ChatItem[];
  more: boolean;
  before: number;
  typedArrivals: number;
  resets: number;
  resetTyped: string[];
}

export type ChatMessage =
  | { t: "state"; state: ChatConn["state"]; session_id?: string; busy?: boolean; attention?: ChatAttention | null; reason?: string }
  | { t: "reset"; items: ChatItem[]; more?: boolean; before?: number }
  | { t: "items"; items: ChatItem[] }
  | { t: "earlier"; items: ChatItem[]; more?: boolean; before?: number };

export const initialChat: ChatStreamState = {
  conn: { state: "waiting", session_id: "", busy: false, attention: null, reason: "" },
  items: [],
  more: false,
  before: 0,
  typedArrivals: 0,
  resets: 0,
  resetTyped: [],
};

export function chatReducer(state: ChatStreamState, msg: ChatMessage): ChatStreamState {
  switch (msg.t) {
    case "state":
      return {
        ...state,
        conn: {
          state: msg.state,
          session_id: msg.session_id ?? "",
          busy: !!msg.busy,
          attention: msg.attention ?? null,
          reason: msg.reason ?? "",
        },
      };
    case "reset": {
      const items = msg.items ?? [];
      const resetTyped = items.filter((it) => it.kind === "user" && it.origin === "typed").map((it) => it.text.trim());
      return { ...state, items, more: !!msg.more, before: msg.before ?? 0, resets: state.resets + 1, resetTyped };
    }
    case "items": {
      const items = state.items.slice();
      const at = new Map(items.map((it, i) => [it.id, i]));
      let typedArrivals = state.typedArrivals;
      for (const it of msg.items ?? []) {
        const i = at.get(it.id);
        if (i === undefined) {
          at.set(it.id, items.length);
          items.push(it);
          if (it.kind === "user" && it.origin === "typed") typedArrivals++;
        } else items[i] = it;
      }
      return { ...state, items, typedArrivals };
    }
    case "earlier": {
      const known = new Set(state.items.map((it) => it.id));
      const older = (msg.items ?? []).filter((it) => !known.has(it.id));
      return { ...state, items: [...older, ...state.items], more: !!msg.more, before: msg.before ?? 0 };
    }
    default:
      return state;
  }
}

export interface ChatStream {
  state: ChatConn;
  items: ChatItem[];
  more: boolean;
  before: number;
  typedArrivals: number;
  resets: number;
  resetTyped: string[];
  send: (msg: { t: "earlier"; before: number }) => boolean;
}

export function useChatStream(sid: string): ChatStream {
  const [s, dispatch] = useReducer(chatReducer, initialChat);
  const sock = useRef<WebSocket | null>(null);

  useEffect(() => {
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const connect = () => {
      const w = new WebSocket(api().wsUrl(`/api/terminals/${sid}/chat`));
      sock.current = w;
      w.onmessage = (ev) => {
        if (w !== sock.current) return;
        try {
          dispatch(JSON.parse(ev.data) as ChatMessage);
        } catch {}
      };
      w.onclose = (ev) => {
        if (closed || w !== sock.current) return;
        if (ev.code === 4409) dispatch({ t: "state", state: "unavailable", reason: "This tab is not a Claude session." });
        if (ev.code === 4404 || ev.code === 4409 || ev.code === 4401) return;
        retry = setTimeout(connect, 1000);
      };
    };
    connect();
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      sock.current?.close();
      sock.current = null;
    };
  }, [sid]);

  const send = useCallback((msg: { t: "earlier"; before: number }): boolean => {
    if (sock.current?.readyState !== WebSocket.OPEN) return false;
    sock.current.send(JSON.stringify(msg));
    return true;
  }, []);

  return { state: s.conn, items: s.items, more: s.more, before: s.before, typedArrivals: s.typedArrivals, resets: s.resets, resetTyped: s.resetTyped, send };
}

export function isSlashCommand(text: string): boolean {
  return (text.startsWith("/") || text.startsWith("!")) && !text.includes("\n");
}

export async function sendToClaude(sid: string, text: string): Promise<void> {
  const url = `/api/terminals/${sid}/input`;
  if (isSlashCommand(text)) {
    await api().post(url, { data: text });
    await api().post(url, { data: "\r" });
    return;
  }
  await api().post(url, { data: text, submit: true });
}

export async function stopClaude(sid: string): Promise<void> {
  await api().post(`/api/terminals/${sid}/input`, { data: "\x1b" });
}

export function toUnifiedDiff(path: string, hunks: PatchHunk[]): string {
  const out = [`--- a/${path}`, `+++ b/${path}`];
  for (const h of hunks) {
    out.push(`@@ -${h.old_start},${h.old_lines} +${h.new_start},${h.new_lines} @@`);
    out.push(...h.lines);
  }
  return out.join("\n");
}

export interface RejectReply {
  ok: boolean;
  path: string;
  line: number;
}

export function rejectHunk(sid: string, toolId: string, hunk: number): Promise<RejectReply> {
  return api().post<RejectReply>(`/api/terminals/${sid}/chat/reject-hunk`, { tool_id: toolId, hunk });
}

export type ReviewMark = "accepted" | "undone";

interface ChatReview {
  marks: Record<string, ReviewMark>;
  mark: (key: string, value: ReviewMark) => void;
}

export const useChatReview = create<ChatReview>((set) => ({
  marks: {},
  mark: (key, value) => set((s) => ({ marks: { ...s.marks, [key]: value } })),
}));

const UNLISTED: ToolStatus[] = ["denied", "error", "running"];

export function isChange(it: ChatItem): boolean {
  const t = it.tool;
  return it.kind === "tool" && !!t && (t.hunks.length > 0 || t.created) && !UNLISTED.includes(t.status);
}

interface ChatClaims {
  ids: Record<string, string>;
  claim: (owner: string, ids: string[]) => void;
  release: (owner: string) => void;
}

const without = (ids: Record<string, string>, owner: string) => Object.fromEntries(Object.entries(ids).filter(([, o]) => o !== owner));

export const useChatClaims = create<ChatClaims>((set) => ({
  ids: {},
  claim: (owner, ids) =>
    set((s) => {
      const next = without(s.ids, owner);
      for (const id of ids) if (!(id in next)) next[id] = owner;
      return { ids: next };
    }),
  release: (owner) => set((s) => ({ ids: without(s.ids, owner) })),
}));

const DEV_URL = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):\d{2,5}[^\s"'<>]*/g;
const SGR = /\x1b\[[0-9;]*m/g;

export function devUrl(text: string): string | null {
  const hits = text.replace(SGR, "").match(DEV_URL);
  if (!hits) return null;
  const url = hits[hits.length - 1].replace(/[.,;:)\]]+$/, "").replace("//0.0.0.0", "//localhost");
  try {
    return LOCAL_HOSTS.has(new URL(url).hostname) ? url : null;
  } catch {
    return null;
  }
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
