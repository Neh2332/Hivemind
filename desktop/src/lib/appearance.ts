import { useEffect, useState } from "react";
import { useApp } from "@/store";
import { inTauri } from "./connection";
import { toast } from "./toast";

export async function applyZoom(zoom: number): Promise<void> {
  if (!inTauri()) return;
  const { getCurrentWebview } = await import("@tauri-apps/api/webview");
  await getCurrentWebview().setZoom(zoom);
}

function previewOwns(): { motion: boolean; glass: boolean } {
  const data = document.documentElement.dataset;
  const preview = data.preview === "1";
  return { motion: preview && data.motion !== undefined, glass: preview && data.glass !== undefined };
}

export function useAppearance(): void {
  const motion = useApp((s) => s.motion);
  const glass = useApp((s) => s.glass);
  const zoom = useApp((s) => s.zoom);
  const themeNotice = useApp((s) => s.themeNotice);
  const [owned] = useState(previewOwns);

  useEffect(() => {
    if (owned.motion) return;
    const data = document.documentElement.dataset;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      if (motion === "reduce" || (motion === "system" && media.matches)) data.motion = "reduce";
      else if (motion === "full") data.motion = "full";
      else delete data.motion;
    };
    apply();
    if (motion !== "system") return;
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [motion, owned]);

  useEffect(() => {
    if (owned.glass) return;
    const data = document.documentElement.dataset;
    if (glass) delete data.glass;
    else data.glass = "off";
  }, [glass, owned]);

  useEffect(() => {
    applyZoom(zoom).catch(() => undefined);
  }, [zoom]);

  useEffect(() => {
    if (!themeNotice || !useApp.getState().themeNotice) return;
    useApp.getState().clearThemeNotice();
    toast("info", "Hivemind now uses the Night theme", "Switch back any time in Settings, Appearance.", undefined, {
      label: "Use Classic",
      run: () => useApp.getState().setThemeId("hivemind"),
    });
  }, [themeNotice]);
}
