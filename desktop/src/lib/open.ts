import { api } from "./api";
import { inTauri } from "./connection";
import { toast } from "./toast";
import type { Workspace } from "./types";
import { type ViewId, useApp } from "@/store";
import { VIEWS } from "@/views/registry";

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

export async function openExternal(url: string): Promise<void> {
  let href: string;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return;
    href = u.href;
  } catch {
    return;
  }
  if (inTauri()) {
    try {
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      await openUrl(href);
    } catch {
      window.open(href, "_blank", "noopener");
    }
    return;
  }
  window.open(href, "_blank", "noopener");
}

export async function openTarget(target: string | null | undefined): Promise<void> {
  if (!target) return;
  const [where, view] = target.trim().split("#");
  const all = await api().get<Workspace[]>("/api/workspaces?archived=true");
  const t = where.trim();
  const hit =
    all.find((w) => w.slug === t) ??
    all.find((w) => w.name.toLowerCase() === t.toLowerCase()) ??
    all.find((w) => norm(w.path) === norm(t)) ??
    all.filter((w) => norm(t).startsWith(norm(w.path) + "/")).sort((a, b) => b.path.length - a.path.length)[0];
  if (!hit) {
    toast("warning", "Not a Hivemind workspace yet", `${t}\nUse New workspace and pick that folder to add it.`, 8000);
    return;
  }
  if (hit.archived) toast("info", `${hit.name} is archived`, "It's open now. Unarchive it from the Workspaces page to keep it in the list.", 6000);
  useApp.getState().openWorkspace(hit.slug);
  if (view && VIEWS.some((v) => v.id === view)) useApp.getState().setView(view as ViewId);
}

export async function listenForOpenRequests(): Promise<() => void> {
  if (!inTauri()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<string>("open-workspace", (e) => void openTarget(e.payload));
}
