import { api } from "./api";
import { confirm } from "./dialogs";
import { confirmLeave } from "./leaveGuard";
import { queryClient } from "./queries";
import { errorText, toast } from "./toast";
import type { AppUpdate } from "./types";

export const UPDATE_COMMAND = "hm-dev desktop-update";

export async function startUpdate(state?: AppUpdate | null): Promise<boolean> {
  if (state?.running) {
    toast("info", "Hivemind is already updating", "The app closes and reopens by itself when the new version is installed.");
    return false;
  }
  if (state && !state.available) {
    toast("warning", "Can't update from here", state.reason);
    return false;
  }
  const ok = await confirm({
    title: "Update Hivemind?",
    body:
      `Hivemind runs ${UPDATE_COMMAND} in the background. It rebuilds the desktop app while you keep working, ` +
      "then closes Hivemind, installs the new version and opens it again.\n\n" +
      "Claude sessions running inside Hivemind stop when it closes. Your chats, notes and tasks are saved and resume after the restart.",
    confirmLabel: "Update and restart",
    tone: "warning",
  });
  if (!ok) return false;
  if (!(await confirmLeave())) return false;
  try {
    const res = await api().post<AppUpdate>("/api/app/update");
    queryClient.setQueryData(["app-update"], res);
    toast("info", "Updating Hivemind", res.message ?? "The app restarts when the new version is installed.", 8000);
    return true;
  } catch (e) {
    toast("error", "The update didn't start", errorText(e));
    void queryClient.invalidateQueries({ queryKey: ["app-update"] });
    return false;
  }
}

export async function showUpdateLog(state: AppUpdate): Promise<void> {
  const failed = state.exit_code !== null && state.exit_code !== 0;
  const again = await confirm({
    title: failed ? "The update failed" : "Update log",
    body: `${state.log || "The log is empty."}\n\nFull log: ${state.log_path}`,
    confirmLabel: failed ? "Try again" : "Close",
    tone: failed ? "danger" : "default",
  });
  if (again && failed) await startUpdate({ ...state, exit_code: null });
}
