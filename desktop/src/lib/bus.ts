import type { ClaudeView } from "@/store";
import type { TerminalInfo } from "./types";

export interface BusEvents {
  "terminal:attach": TerminalInfo;
  "terminal:focus": void;
  "terminal:chats": void;
  "terminal:new-shell": void;
  "terminal:restart": { fresh: boolean };
  "terminal:resume": { sessionId: string };
  "terminal:view": { view: ClaudeView };
  "terminal:send": { text: string; submit?: boolean };
  "composer:insert": { text: string };
  "chat:find": void;
  "files:open": { path: string; line: number | null };
}

type Handler<T> = (payload: T) => void;

const handlers = new Map<keyof BusEvents, Set<Handler<unknown>>>();

const HELD_MS = 5000;
let held: { payload: BusEvents["files:open"]; at: number } | null = null;

export function on<K extends keyof BusEvents>(event: K, handler: Handler<BusEvents[K]>): () => void {
  let set = handlers.get(event);
  if (!set) {
    set = new Set();
    handlers.set(event, set);
  }
  set.add(handler as Handler<unknown>);
  if (event === "files:open" && held) {
    const { payload, at } = held;
    held = null;
    if (Date.now() - at < HELD_MS) (handler as Handler<BusEvents["files:open"]>)(payload);
  }
  return () => set!.delete(handler as Handler<unknown>);
}

export function emit<K extends keyof BusEvents>(event: K, ...payload: BusEvents[K] extends void ? [] : [BusEvents[K]]): void {
  const set = handlers.get(event);
  if (event === "files:open" && !set?.size) held = { payload: payload[0] as BusEvents["files:open"], at: Date.now() };
  for (const h of set ?? []) h(payload[0]);
}
