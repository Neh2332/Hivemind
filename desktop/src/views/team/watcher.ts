import { api, ws } from "@/lib/api";
import { confirm } from "@/lib/dialogs";
import { keysFor, queryClient } from "@/lib/queries";
import { run } from "@/lib/toast";

export interface StatusLook {
  symbol: string;
  word: string;
  tone: string;
}

export const watcherLook = (on: boolean): StatusLook =>
  on ? { symbol: "●", word: "Watcher on", tone: "success" } : { symbol: "○", word: "Watcher off", tone: "warning" };

export async function setWatcher(slug: string, enabled: boolean): Promise<boolean> {
  if (!enabled) {
    const ok = await confirm({
      title: "Turn the watcher off?",
      body: "Hivemind stops watching tool calls for repeated failures and stops delivering notes to agents until you turn it on again. Notes already queued wait until then.",
      confirmLabel: "Turn off",
      tone: "danger",
    });
    if (!ok) return false;
  }
  const res = await run(() => api().post<{ ok: boolean; enabled: boolean; message: string }>(`${ws(slug)}/watch/enabled`, { enabled }), { invalidate: keysFor(slug, "watch") });
  await queryClient.invalidateQueries({ queryKey: ["watch", slug] });
  return res !== undefined;
}

export async function toggleWatcher(slug: string): Promise<boolean> {
  const cur = await api().get<{ enabled: boolean }>(`${ws(slug)}/watch/notes?limit=1`).catch(() => null);
  if (!cur) return false;
  return setWatcher(slug, !cur.enabled);
}
