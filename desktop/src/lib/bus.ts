import type { ClaudeView } from "@/store";
import type { TerminalInfo } from "./types";

export interface BusEvents {
  "terminal:attach": TerminalInfo;
  "terminal:focus": void;
  "terminal:chats": void;
  "terminal:new-shell": void;
  "terminal:restart": { fresh: boolean };
  "terminal:view": { view: ClaudeView };
  "terminal:send": { text: string; submit?: boolean };
  "composer:insert": { text: string };
  "chat:find": void;
}

type Handler<T> = (payload: T) => void;

const handlers = new Map<keyof BusEvents, Set<Handler<unknown>>>();

export function on<K extends keyof BusEvents>(event: K, handler: Handler<BusEvents[K]>): () => void {
  let set = handlers.get(event);
  if (!set) {
    set = new Set();
    handlers.set(event, set);
  }
  set.add(handler as Handler<unknown>);
  return () => set!.delete(handler as Handler<unknown>);
}

export function emit<K extends keyof BusEvents>(event: K, ...payload: BusEvents[K] extends void ? [] : [BusEvents[K]]): void {
  for (const h of handlers.get(event) ?? []) h(payload[0]);
}
