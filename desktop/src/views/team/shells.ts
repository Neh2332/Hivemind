import { api, ws } from "@/lib/api";
import { confirm } from "@/lib/dialogs";
import { keysFor, queryClient } from "@/lib/queries";
import { errorText, run, toast } from "@/lib/toast";
import type { Shell, ShellStatus } from "@/lib/types";

export const SHELL_STATUS: Record<ShellStatus, { symbol: string; word: string; tone: string }> = {
  running: { symbol: "●", word: "running", tone: "accent" },
  finished: { symbol: "✓", word: "finished", tone: "success" },
  stopped: { symbol: "■", word: "stopped", tone: "danger" },
  unknown: { symbol: "?", word: "no output", tone: "" },
};

export function sortShells(list: Shell[]): Shell[] {
  return [...list].sort((a, b) => {
    const ra = a.status === "running" ? 0 : 1;
    const rb = b.status === "running" ? 0 : 1;
    return ra - rb || b.started - a.started;
  });
}

export function stoppedText(s: Shell): string {
  if (s.status !== "stopped") return "";
  if (s.stopped_by === "you") return "Stopped by you";
  if (s.stopped_by === "claude") return "Stopped by Claude";
  return "Stopped";
}

const refresh = (slug: string) => queryClient.invalidateQueries({ queryKey: ["shells", slug] });

export async function stopShell(slug: string, s: Shell): Promise<boolean> {
  const names = s.processes.map((p) => `${p.name || "process"} ${p.pid}`).join(", ");
  const ok = await confirm({
    title: `Stop ${s.title}?`,
    body:
      "Hivemind ends this shell and every process it started" +
      (names ? ` (${names})` : "") +
      ". Claude sees the command end. Anything that depends on it, such as an app using this server, stops working until it is started again.",
    confirmLabel: "Stop shell",
    tone: "danger",
  });
  if (!ok) return false;
  await run(() => api().post(`${ws(slug)}/shells/${encodeURIComponent(s.id)}/stop`), { invalidate: keysFor(slug, "shells") });
  await refresh(slug);
  return true;
}

export async function removeShell(slug: string, s: Shell): Promise<boolean> {
  const res = await run(() => api().del(`${ws(slug)}/shells/${encodeURIComponent(s.id)}`), { quiet: true, invalidate: keysFor(slug, "shells") });
  await refresh(slug);
  return res !== undefined;
}

export async function clearShells(slug: string): Promise<void> {
  const res = await run(() => api().post<{ removed: number }>(`${ws(slug)}/shells/clear`), { quiet: true, invalidate: keysFor(slug, "shells") });
  if (res) toast("success", res.removed ? `Removed ${res.removed} ended shell${res.removed === 1 ? "" : "s"}` : "No ended shells to remove");
  await refresh(slug);
}

export function copyCommand(s: Shell): void {
  const p = navigator.clipboard?.writeText(s.command);
  if (!p) {
    toast("error", "Couldn't copy", "The clipboard is not available.");
    return;
  }
  p.then(
    () => toast("success", "Command copied"),
    (e) => toast("error", "Couldn't copy", errorText(e)),
  );
}
