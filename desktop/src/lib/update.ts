import { create } from "zustand";
import { api } from "./api";
import { confirm } from "./dialogs";
import { confirmLeave } from "./leaveGuard";
import { queryClient } from "./queries";
import { errorText, toast } from "./toast";
import type { AppUpdate, AppUpdateMode } from "./types";

export const useChecking = create<{ on: boolean }>(() => ({ on: false }));

export type UpdateStage = "idle" | "checking" | "update" | "restart" | "building" | "built" | "installing" | "restarting" | "failed";

export const pendingCount = (s: AppUpdate) => s.desktop_changes + (s.remote?.behind ?? 0);

export function updateStage(s: AppUpdate | undefined, checking: boolean): UpdateStage {
  if (checking) return "checking";
  if (!s) return "idle";
  if (s.running) return s.phase === "installing" || s.phase === "restarting" ? s.phase : "building";
  if (s.phase === "failed") return "failed";
  if (s.phase === "built") return "built";
  if (pendingCount(s) > 0 || s.desktop_dirty) return "update";
  if (s.python_stale) return "restart";
  return "idle";
}

const busyLine = (s: AppUpdate) =>
  s.busy.length ? `\n\nClaude is working in: ${s.busy.join(", ")}. A running turn stops.` : "";

async function post(mode: AppUpdateMode, pull = false): Promise<boolean> {
  try {
    const res = await api().post<AppUpdate>("/api/app/update", { mode, pull, keep_claude: false });
    queryClient.setQueryData(["app-update"], res);
    toast("info", mode === "build" ? "Building the update" : "Restarting Hivemind", res.message || undefined, 8000);
    return true;
  } catch (e) {
    toast("error", "The update didn't start", errorText(e));
    void queryClient.invalidateQueries({ queryKey: ["app-update"] });
    return false;
  }
}

export async function checkAndUpdate(state?: AppUpdate | null): Promise<boolean> {
  if (useChecking.getState().on) return false;
  if (state?.running) {
    toast("info", "Hivemind is already updating", "The button changes to Restart to update when the build is ready.");
    return false;
  }
  if (state && !state.available) {
    toast("warning", "Can't update from here", state.reason);
    return false;
  }
  useChecking.setState({ on: true });
  let s: AppUpdate;
  try {
    s = await api().post<AppUpdate>("/api/app/update/check");
    queryClient.setQueryData(["app-update"], s);
  } catch (e) {
    toast("error", "Couldn't check for updates", errorText(e));
    return false;
  } finally {
    useChecking.setState({ on: false });
  }
  const behind = s.remote?.behind ?? 0;
  if (s.remote?.error && pendingCount(s) === 0 && !s.desktop_dirty) {
    toast("warning", "Couldn't check the remote", s.remote.error);
    return false;
  }
  if (pendingCount(s) === 0 && !s.desktop_dirty) {
    toast("success", "Hivemind is up to date.", undefined, 10_000, { label: "Rebuild anyway", run: () => void post("build") });
    return false;
  }
  const lines = [...new Set([...(s.remote?.subjects ?? []), ...s.whats_new])].slice(0, 10);
  const body = [
    lines.length ? `What's new:\n${lines.join("\n")}` : "",
    behind > 0 ? `Your checkout is ${behind} commit${behind === 1 ? "" : "s"} behind ${s.remote?.upstream}. Hivemind pulls them first (fast-forward only).` : "",
    "Hivemind builds the new version in the background. You keep working, and the button changes to Restart to update when it is ready.",
  ]
    .filter(Boolean)
    .join("\n\n");
  const ok = await confirm({ title: "Update Hivemind?", body, confirmLabel: behind > 0 ? "Pull and build" : "Build" });
  return ok ? post("build", behind > 0) : false;
}

export async function restartToUpdate(state: AppUpdate): Promise<boolean> {
  const ok = await confirm({
    title: "Restart to update?",
    body: `Hivemind closes, installs the new version and opens again.${busyLine(state)}`,
    confirmLabel: "Restart now",
    tone: "warning",
  });
  if (!ok || !(await confirmLeave())) return false;
  return post("install");
}

export async function restartOnly(state: AppUpdate): Promise<boolean> {
  const ok = await confirm({
    title: "Restart Hivemind?",
    body: `Python files changed since this window started. Restart to load them.${busyLine(state)}`,
    confirmLabel: "Restart now",
    tone: "warning",
  });
  if (!ok || !(await confirmLeave())) return false;
  return post("restart");
}

export async function showUpdateLog(state: AppUpdate): Promise<void> {
  const failed = state.phase === "failed";
  const again = await confirm({
    title: failed ? "The update failed" : "Update log",
    body: `${state.log || "The log is empty."}\n\nFull log: ${state.log_path}`,
    confirmLabel: failed ? "Try again" : "Close",
    tone: failed ? "danger" : "default",
  });
  if (!again || !failed) return;
  if (state.mode === "restart") await restartOnly(state);
  else await post("build");
}
