import { api } from "@/lib/api";
import { chatSocketPath } from "./api";
import { useChat } from "./store";
import type { ChatEvent, ChatSnapshot } from "./types";

export const reconnectDelay = (retry: number, rand: () => number = Math.random) => Math.min(5000, 250 * 2 ** retry) * (0.5 + rand() / 2);

const NO_RETRY = new Set([4401, 4404]);

export function connectChat(slug: string): () => void {
  let sock: WebSocket | null = null;
  let retry = 0;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;
  let held: ChatEvent[] | null = null;
  let pending: ChatEvent[] = [];

  const flush = () => {
    frame = 0;
    if (!pending.length) return;
    const batch = pending;
    pending = [];
    useChat.getState().applyBatch(slug, batch);
  };

  const again = () => {
    if (closed) return;
    timer = setTimeout(open, reconnectDelay(retry++));
  };

  const onMessage = (data: string) => {
    let msg: { t?: string } & Record<string, unknown>;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    const store = useChat.getState();
    if (msg.t === "snapshot") {
      held = null;
      pending = [];
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      retry = 0;
      store.snapshot(slug, msg as unknown as ChatSnapshot);
    } else if (msg.t === "synced") {
      const batch = held ?? [];
      held = null;
      retry = 0;
      if (batch.length) store.applyBatch(slug, batch);
      store.setSynced(slug, true);
    } else if (msg.t === "event") {
      const { t: _t, ...event } = msg;
      if (held) held.push(event as unknown as ChatEvent);
      else {
        pending.push(event as unknown as ChatEvent);
        if (!frame) frame = requestAnimationFrame(flush);
      }
    }
  };

  function open() {
    if (closed) return;
    let w: WebSocket;
    try {
      w = new WebSocket(api().wsUrl(chatSocketPath(slug)));
    } catch {
      again();
      return;
    }
    sock = w;
    held = [];
    w.onopen = () => {
      const cur = useChat.getState().chats[slug];
      w.send(JSON.stringify(cur?.epoch ? { t: "subscribe", epoch: cur.epoch, after_seq: cur.seq } : { t: "subscribe" }));
    };
    w.onmessage = (ev) => onMessage(String(ev.data));
    w.onclose = (ev) => {
      if (sock !== w) return;
      sock = null;
      held = null;
      if (frame) cancelAnimationFrame(frame);
      flush();
      useChat.getState().setSynced(slug, false);
      if (!NO_RETRY.has(ev.code)) again();
    };
  }

  open();

  return () => {
    closed = true;
    clearTimeout(timer);
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    const w = sock;
    sock = null;
    if (w) {
      w.onclose = null;
      w.close();
    }
    useChat.getState().setSynced(slug, false);
  };
}
