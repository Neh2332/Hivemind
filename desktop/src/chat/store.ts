import { create } from "zustand";
import { type ChatEvent, type ChatItem, type ChatSnapshot, type ChatState, EMPTY_STATE, STREAMED_KINDS } from "./types";

export interface ChatSlice {
  items: Record<string, ChatItem>;
  order: string[];
  seq: number;
  epoch: string;
  state: ChatState;
  synced: boolean;
  stopped: boolean;
  requests: string[];
}

export const EMPTY_SLICE: ChatSlice = { items: {}, order: [], seq: 0, epoch: "", state: EMPTY_STATE, synced: false, stopped: false, requests: [] };

interface ChatStore {
  chats: Record<string, ChatSlice>;
  applyBatch: (slug: string, events: ChatEvent[]) => void;
  snapshot: (slug: string, payload: ChatSnapshot) => void;
  prepend: (slug: string, older: ChatItem[]) => void;
  setSynced: (slug: string, synced: boolean) => void;
  markStopped: (slug: string) => void;
  reset: (slug: string) => void;
}

interface ChatTextStore {
  text: Record<string, Record<string, string>>;
}

export const useChatText = create<ChatTextStore>()(() => ({ text: {} }));

const streamed = (item: ChatItem) => STREAMED_KINDS.includes(item.kind);

const structural = (item: ChatItem): ChatItem => {
  if (!streamed(item) || item.text === undefined) return item;
  const { text: _text, ...rest } = item;
  return rest;
};

const pendingRequest = (item: ChatItem) => item.kind === "request" && item.request?.state === "pending";

export const busy = (s: string | undefined) => s === "starting" || s === "running" || s === "waiting";

const patchText = (slug: string, next: Record<string, string>) => {
  if (!Object.keys(next).length) return;
  useChatText.setState((s) => ({ text: { ...s.text, [slug]: { ...s.text[slug], ...next } } }));
};

export const useChat = create<ChatStore>()((set, get) => {
  const put = (slug: string, slice: ChatSlice) => set((s) => ({ chats: { ...s.chats, [slug]: slice } }));

  return {
    chats: {},

    applyBatch: (slug, events) => {
      const cur = get().chats[slug] ?? EMPTY_SLICE;
      const known = useChatText.getState().text[slug] ?? {};
      const next: Record<string, string> = {};
      let { items, order, state, requests, stopped } = cur;
      let seq = cur.seq;
      let itemsOwned = false;
      let orderOwned = false;
      let requestsTouched = false;
      let changed = false;

      for (const ev of events) {
        if (ev.seq <= seq) continue;
        seq = ev.seq;
        if (ev.type === "delta") {
          next[ev.id] = (next[ev.id] ?? known[ev.id] ?? "") + ev.text;
        } else if (ev.type === "upsert") {
          const item = ev.item;
          if (streamed(item) && item.text !== undefined) next[item.id] = item.text;
          if (!itemsOwned) {
            items = { ...items };
            itemsOwned = true;
          }
          if (!(item.id in items)) {
            if (!orderOwned) {
              order = [...order];
              orderOwned = true;
            }
            order.push(item.id);
          }
          if (item.kind === "request" || items[item.id]?.kind === "request") requestsTouched = true;
          items[item.id] = structural(item);
          changed = true;
        } else {
          state = { ...state, ...ev.state };
          if (busy(state.state)) stopped = false;
          changed = true;
        }
      }

      patchText(slug, next);
      if (seq === cur.seq) return;
      if (requestsTouched) requests = order.filter((id) => pendingRequest(items[id]));
      put(slug, changed ? { ...cur, items, order, state, requests, stopped, seq } : { ...cur, seq });
    },

    snapshot: (slug, payload) => {
      const cur = get().chats[slug] ?? EMPTY_SLICE;
      const list = Array.isArray(payload.items) ? payload.items : Object.values(payload.items ?? {});
      const items: Record<string, ChatItem> = {};
      const text: Record<string, string> = {};
      for (const item of list) {
        if (streamed(item) && item.text !== undefined) text[item.id] = item.text;
        items[item.id] = structural(item);
      }
      const order = (payload.order ?? list.map((i) => i.id)).filter((id) => id in items);
      useChatText.setState((s) => ({ text: { ...s.text, [slug]: text } }));
      const state = { ...EMPTY_STATE, ...payload.state };
      put(slug, {
        items,
        order,
        seq: payload.seq,
        epoch: payload.epoch,
        state,
        synced: true,
        stopped: busy(state.state) ? false : cur.stopped,
        requests: order.filter((id) => pendingRequest(items[id])),
      });
    },

    prepend: (slug, older) => {
      const cur = get().chats[slug];
      if (!cur) return;
      const fresh = older.filter((item) => !(item.id in cur.items));
      if (!fresh.length) return;
      const items = { ...cur.items };
      const text: Record<string, string> = {};
      for (const item of fresh) {
        if (streamed(item) && item.text !== undefined) text[item.id] = item.text;
        items[item.id] = structural(item);
      }
      patchText(slug, text);
      put(slug, { ...cur, items, order: [...fresh.map((i) => i.id), ...cur.order] });
    },

    setSynced: (slug, synced) => {
      const cur = get().chats[slug] ?? EMPTY_SLICE;
      if (cur.synced !== synced) put(slug, { ...cur, synced });
    },

    markStopped: (slug) => {
      const cur = get().chats[slug] ?? EMPTY_SLICE;
      if (!cur.stopped) put(slug, { ...cur, stopped: true });
    },

    reset: (slug) => {
      set((s) => {
        const { [slug]: _gone, ...rest } = s.chats;
        return { chats: rest };
      });
      useChatText.setState((s) => {
        const { [slug]: _gone, ...rest } = s.text;
        return { text: rest };
      });
    },
  };
});
