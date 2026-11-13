import type { ApiClient } from "./api";
import type { StreamMessage } from "./types";

type ChangeHandler = (workspace: string | null, topics: string[]) => void;
type StatusHandler = (connected: boolean) => void;

export class LiveStream {
  private socket: WebSocket | null = null;
  private subs = new Set<string>();
  private changeHandlers = new Set<ChangeHandler>();
  private statusHandlers = new Set<StatusHandler>();
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pinger: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  connected = false;

  constructor(private client: ApiClient) {}

  start(): void {
    this.closed = false;
    this.open();
  }

  stop(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.pinger) clearInterval(this.pinger);
    this.socket?.close();
  }

  private open(): void {
    const sock = new WebSocket(this.client.wsUrl("/api/stream"));
    this.socket = sock;
    sock.onopen = () => {
      this.retry = 0;
      this.setConnected(true);
      if (this.subs.size) this.send({ type: "subscribe", workspaces: [...this.subs] });
      this.pinger = setInterval(() => this.send({ type: "ping" }), 20000);
    };
    sock.onmessage = (ev) => {
      let msg: StreamMessage;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.type === "changed") {
        for (const h of this.changeHandlers) h(msg.workspace, msg.topics);
      } else if (msg.type === "hello" && this.retry === 0) {
        for (const h of this.changeHandlers) h(null, ["*"]);
      }
    };
    sock.onclose = () => {
      if (this.pinger) clearInterval(this.pinger);
      this.setConnected(false);
      if (this.closed) return;
      const delay = Math.min(5000, 250 * 2 ** this.retry++);
      this.timer = setTimeout(() => this.open(), delay);
    };
    sock.onerror = () => sock.close();
  }

  private setConnected(value: boolean): void {
    if (this.connected === value) return;
    this.connected = value;
    for (const h of this.statusHandlers) h(value);
  }

  private send(msg: object): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(msg));
  }

  subscribe(slug: string): void {
    if (this.subs.has(slug)) return;
    this.subs.add(slug);
    this.send({ type: "subscribe", workspaces: [slug] });
  }

  unsubscribe(slug: string): void {
    if (!this.subs.delete(slug)) return;
    this.send({ type: "unsubscribe", workspaces: [slug] });
  }

  onChange(h: ChangeHandler): () => void {
    this.changeHandlers.add(h);
    return () => this.changeHandlers.delete(h);
  }

  onStatus(h: StatusHandler): () => void {
    this.statusHandlers.add(h);
    return () => this.statusHandlers.delete(h);
  }
}

let current: LiveStream | null = null;

export function setStream(s: LiveStream): void {
  current = s;
}

export function stream(): LiveStream {
  if (!current) throw new Error("Live stream is not connected yet.");
  return current;
}
