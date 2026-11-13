import { inTauri } from "./connection";

let permission: boolean | null = null;

async function allowed(): Promise<boolean> {
  if (!inTauri()) return false;
  if (permission !== null) return permission;
  const { isPermissionGranted, requestPermission } = await import("@tauri-apps/plugin-notification");
  permission = (await isPermissionGranted()) || (await requestPermission()) === "granted";
  return permission;
}

export async function notify(title: string, body: string, onlyWhenHidden = true): Promise<void> {
  if (onlyWhenHidden && document.hasFocus()) return;
  try {
    if (!(await allowed())) return;
    const { sendNotification } = await import("@tauri-apps/plugin-notification");
    sendNotification({ title, body });
  } catch {
    /* notifications are best effort */
  }
}
