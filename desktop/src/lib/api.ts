import type { Connection } from "./connection";

export class ApiError extends Error {
  constructor(
    public status: number,
    public detail: string,
  ) {
    super(detail);
  }
}

function detailOf(body: unknown, fallback: string): string {
  if (body && typeof body === "object" && "detail" in body) {
    const d = (body as { detail: unknown }).detail;
    if (typeof d === "string") return d;
    if (Array.isArray(d)) {
      return d
        .map((x) => (x && typeof x === "object" && "msg" in x ? String((x as { msg: unknown }).msg) : String(x)))
        .join("; ");
    }
  }
  return fallback;
}

export class ApiClient {
  readonly base: string;

  constructor(private conn: Connection) {
    this.base = `http://127.0.0.1:${conn.port}`;
  }

  get port(): number {
    return this.conn.port;
  }

  private async send(method: string, path: string, headers: Record<string, string>, body?: BodyInit): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(this.base + path, { method, headers: { Authorization: `Bearer ${this.conn.token}`, ...headers }, body });
    } catch {
      throw new ApiError(0, "Can't reach Hivemind's local server.");
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new ApiError(res.status, detailOf(text ? safeJson(text) : null, `${res.status} ${res.statusText}`));
    }
    return res;
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.send(method, path, body !== undefined ? { "Content-Type": "application/json" } : {}, body !== undefined ? JSON.stringify(body) : undefined);
    const text = await res.text();
    return (text ? safeJson(text) : null) as T;
  }

  async blob(path: string): Promise<Blob> {
    const res = await this.send("GET", path, {});
    return res.blob();
  }

  async upload<T>(path: string, body: Blob | ArrayBuffer): Promise<T> {
    const res = await this.send("POST", path, { "Content-Type": "application/octet-stream" }, body);
    const text = await res.text();
    return (text ? safeJson(text) : null) as T;
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>("GET", path);
  }

  post<T>(path: string, body: unknown = {}): Promise<T> {
    return this.request<T>("POST", path, body);
  }

  patch<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>("PATCH", path, body);
  }

  del<T>(path: string): Promise<T> {
    return this.request<T>("DELETE", path);
  }

  wsUrl(path: string): string {
    return `ws://127.0.0.1:${this.conn.port}${path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(this.conn.token)}`;
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return { detail: text };
  }
}

let current: ApiClient | null = null;

export function setApi(client: ApiClient): void {
  current = client;
}

export function api(): ApiClient {
  if (!current) throw new Error("API is not connected yet.");
  return current;
}

export const ws = (slug: string) => `/api/ws/${encodeURIComponent(slug)}`;
