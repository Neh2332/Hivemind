import { useChat } from "./store";

export function stateLook(synced: boolean, state: string, connected: boolean, stopped: boolean) {
  if (!synced) return { status: "idle", word: "Connecting…", symbol: "○" };
  if (state === "error") return { status: "fail", word: "Error", symbol: "✕" };
  if (state === "starting") return { status: "working", word: "Starting Claude…", symbol: "◌" };
  if (state === "running") return { status: "working", word: "Working", symbol: "●" };
  if (state === "waiting") return { status: "needs you", word: "Waiting for you", symbol: "?" };
  if (!connected && stopped) return { status: "idle", word: "Stopped", symbol: "■" };
  return { status: "idle", word: "Idle", symbol: "○" };
}

export function useStateLook(slug: string) {
  const state = useChat((s) => s.chats[slug]?.state.state) ?? "idle";
  const connected = useChat((s) => s.chats[slug]?.state.connected) ?? false;
  const synced = useChat((s) => s.chats[slug]?.synced) ?? false;
  const stoppedFlag = useChat((s) => s.chats[slug]?.stopped) ?? false;
  const stoppedNotice = useChat((s) => {
    const c = s.chats[slug];
    const last = c?.items[c.order[c.order.length - 1]];
    return last?.kind === "notice" && last.text === "Stopped.";
  });
  return stateLook(synced, state, connected, stoppedFlag || stoppedNotice);
}
