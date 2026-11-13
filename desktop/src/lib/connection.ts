export interface Connection {
  port: number;
  token: string;
  version?: string;
  open?: string | null;
}

interface TauriServerInfo {
  port: number;
  token: string;
  version?: string;
  error?: string;
  open?: string | null;
}

export const inTauri = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const DEV_KEY = "hivemind.dev-connection";

function devConnection(): Connection | null {
  const params = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const port = Number(params.get("port"));
  const token = hash.get("token");
  if (port && token) {
    const conn = { port, token };
    try {
      sessionStorage.setItem(DEV_KEY, JSON.stringify(conn));
    } catch {
      /* storage unavailable */
    }
    history.replaceState(null, "", window.location.pathname);
    return conn;
  }
  try {
    const saved = sessionStorage.getItem(DEV_KEY);
    return saved ? (JSON.parse(saved) as Connection) : null;
  } catch {
    return null;
  }
}

export async function connect(timeoutMs = 30000): Promise<Connection> {
  if (!inTauri()) {
    const dev = devConnection();
    if (!dev) {
      throw new Error("Start the API with `uv run hm serve --dev` and open the UI link it prints.");
    }
    return dev;
  }
  const { invoke } = await import("@tauri-apps/api/core");
  const started = Date.now();
  for (;;) {
    const info = await invoke<TauriServerInfo | null>("server_info");
    if (info?.error) throw new Error(info.error);
    if (info?.port && info.token) return { port: info.port, token: info.token, version: info.version, open: info.open };
    if (Date.now() - started > timeoutMs) {
      throw new Error("Hivemind's local server did not start in time. Check that `hm` (or `uv`) is installed.");
    }
    await new Promise((r) => setTimeout(r, 150));
  }
}
