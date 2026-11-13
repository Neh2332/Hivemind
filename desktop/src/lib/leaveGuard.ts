import { inTauri } from "./connection";

export type LeaveGuard = () => Promise<boolean>;

let guard: LeaveGuard | null = null;

export function setLeaveGuard(next: LeaveGuard): () => void {
  guard = next;
  return () => {
    if (guard === next) guard = null;
  };
}

export async function confirmLeave(): Promise<boolean> {
  return guard ? guard() : true;
}

export function guarded(go: () => void): void {
  if (!guard) {
    go();
    return;
  }
  void guard().then((ok) => ok && go());
}

export async function installCloseGuard(): Promise<() => void> {
  if (!inTauri()) return () => {};
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow().onCloseRequested(async (event) => {
    let ok = true;
    try {
      ok = await confirmLeave();
    } catch {
      ok = true;
    }
    if (!ok) event.preventDefault();
  });
}
