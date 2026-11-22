import type { ChatItem } from "@/lib/chat";
import { FIXTURES } from "@/test/fixtures";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);
const DEV_KEY = "hivemind.dev-connection";
const ts = new Date().toISOString();
let showApprovals = false;

export const SCREENS: Record<string, string> = {
  prompt: "\x1b[?2004h\x1b[2J\x1b[H> \x1b[7m \x1b[0m\r\n\r\n  ? for shortcuts",
  busy: "\x1b[?2004h\x1b[2J\x1b[H* Thinking... (esc to interrupt)\r\n\r\n> \x1b[7m \x1b[0m\r\n\r\n  ? for shortcuts",
};

export const CHAT_ITEMS: ChatItem[] = [
  { id: "u1", kind: "user", ts, text: "Add a dark mode toggle to the settings page.", origin: "typed" },
  { id: "a1", kind: "assistant", ts, text: "I'll start by reading the settings view, then wire the toggle to the theme store." },
  {
    id: "t1",
    kind: "tool",
    ts,
    text: "",
    tool: { name: "Read", detail: "src/views/SettingsView.tsx", input: "", status: "done", output: "", path: "src/views/SettingsView.tsx", created: false, hunks: [], test: null, command: "" },
  },
  { id: "a2", kind: "assistant", ts, text: "The toggle is in place and uses `setTheme`. Tests pass." },
  { id: "n1", kind: "notice", ts, text: "Session resumed.", level: "info" },
];

export function isLocalUrl(url: string | URL): boolean {
  try {
    const u = new URL(String(url), window.location.href);
    return ["http:", "https:", "ws:", "wss:"].includes(u.protocol) && LOCAL_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

function fixtureFor(path: string): unknown {
  for (const [re, value] of FIXTURES) if (re.test(path)) return structuredClone(value);
  return undefined;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const raw = input instanceof Request ? input.url : String(input);
  if (!isLocalUrl(raw)) return Promise.reject(new TypeError(`Preview blocks non-localhost request: ${raw}`));
  const url = new URL(raw, window.location.href);
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (method === "POST" && /\/terminals$/.test(url.pathname)) {
    const body = JSON.parse(String(init?.body ?? "{}")) as { kind?: string };
    const kind = body.kind === "shell" ? "shell" : "manager";
    const info = { id: `preview-${kind}`, workspace: "demo", kind, title: kind === "shell" ? "Shell" : "Claude", argv: [kind === "shell" ? "pwsh" : "claude"], rows: 24, cols: 80, created: Date.now() / 1000, alive: true, exit_code: null, error: "", remote_control: false };
    return Promise.resolve(json(200, info));
  }
  if (method !== "GET") return Promise.resolve(json(200, {}));
  if (!showApprovals && /\/approvals$/.test(url.pathname)) return Promise.resolve(json(200, []));
  const value = fixtureFor(url.pathname);
  return Promise.resolve(value === undefined ? json(404, { detail: `No preview fixture for ${url.pathname}` }) : json(200, value));
}

type Handler = ((ev: { data?: string; code?: number }) => void) | null;
type Kind = "stream" | "chat" | "io";

export function makeFakeWebSocket(RealWebSocket: typeof WebSocket, screen: string) {
  return class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readonly url!: string;
    readyState = 0;
    onopen: Handler = null;
    onmessage: Handler = null;
    onclose: Handler = null;
    onerror: Handler = null;
    private kind!: Kind;

    constructor(url: string | URL, protocols?: string | string[]) {
      if (!isLocalUrl(url)) throw new DOMException(`Preview blocks non-localhost socket: ${String(url)}`, "SecurityError");
      const href = String(url);
      const proto = Array.isArray(protocols) ? protocols : protocols ? [protocols] : [];
      if (proto.includes("vite-hmr")) return new RealWebSocket(url, protocols) as unknown as FakeWebSocket;
      this.url = href;
      const path = new URL(href).pathname;
      this.kind = path.endsWith("/chat") ? "chat" : path.endsWith("/io") ? "io" : "stream";
      setTimeout(() => this.start(), 0);
    }

    private emit(msg: object): void {
      if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(msg) });
    }

    private start(): void {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.onopen?.({});
      if (this.kind === "stream") {
        this.emit({ type: "hello", version: "preview" });
        this.emit({ type: "changed", workspace: "demo", topics: ["overview"] });
      } else if (this.kind === "chat") {
        this.emit({ t: "state", state: "live", session_id: "preview", busy: false, attention: null, reason: "" });
        this.emit({ t: "reset", items: structuredClone(CHAT_ITEMS), more: false, before: 0 });
      } else {
        this.emit({ t: "replay", d: SCREENS[screen] ?? SCREENS.prompt, info: { alive: true } });
      }
    }

    send(data: string): void {
      if (this.readyState !== 1) return;
      let msg: { type?: string; t?: string; d?: string };
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }
      if (this.kind === "stream" && msg.type === "ping") this.emit({ type: "pong" });
      else if (this.kind === "io" && msg.t === "i" && msg.d) this.emit({ t: "o", d: msg.d });
    }

    close(): void {
      if (this.readyState >= 2) return;
      this.readyState = 3;
      setTimeout(() => this.onclose?.({ code: 1000 }), 0);
    }
  };
}

export function installFakeApi(opts: { screen?: string; approvals?: boolean } = {}): () => void {
  showApprovals = !!opts.approvals;
  const realFetch = window.fetch;
  const realSocket = window.WebSocket;
  const realOpen = window.open;
  window.fetch = fakeFetch as typeof fetch;
  window.WebSocket = makeFakeWebSocket(realSocket, opts.screen ?? "prompt") as unknown as typeof WebSocket;
  window.open = ((url?: string | URL) => {
    console.info(`[preview] open ${String(url)}`);
    return null;
  }) as typeof window.open;
  try {
    sessionStorage.setItem(DEV_KEY, JSON.stringify({ port: 1, token: "preview" }));
  } catch {
    return () => undefined;
  }
  return () => {
    window.fetch = realFetch;
    window.WebSocket = realSocket;
    window.open = realOpen;
    try {
      sessionStorage.removeItem(DEV_KEY);
    } catch {
      return;
    }
  };
}
