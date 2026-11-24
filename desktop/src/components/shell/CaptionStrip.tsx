import { Check, Copy, Download, LoaderCircle, Menu as MenuIcon, Minus, RotateCw, Search, Square, TriangleAlert, X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { inTauri } from "@/lib/connection";
import { useAppUpdate, useOverview } from "@/lib/queries";
import { checkAndUpdate, pendingCount, restartOnly, restartToUpdate, showUpdateLog, type UpdateStage, updateStage, useChecking } from "@/lib/update";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { AccountChip } from "../AccountChip";
import { IconChevronDown, IconSwitcher } from "../icons";
import { LivePill } from "./LivePill";
import { useNavDrawer } from "./NavDrawer";

function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void (async () => {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      setMaximized(await win.isMaximized());
      unlisten = await win.onResized(async () => setMaximized(await win.isMaximized()));
    })();
    return () => unlisten?.();
  }, []);
  const call = async (what: "minimize" | "toggleMaximize" | "close") => {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow()[what]();
  };
  return (
    <div className="window-controls">
      <button onClick={() => void call("minimize")} aria-label="Minimize" title="Minimize">
        <Minus size={15} />
      </button>
      <button onClick={() => void call("toggleMaximize")} aria-label="Maximize" title={maximized ? "Restore" : "Maximize"}>
        {maximized ? <Copy size={12} style={{ transform: "scaleX(-1)" }} /> : <Square size={12} />}
      </button>
      <button className="close" onClick={() => void call("close")} aria-label="Close" title="Close">
        <X size={16} />
      </button>
    </div>
  );
}

const SPIN = <LoaderCircle size={15} className="spin" />;

function UpdateButton() {
  const { data } = useAppUpdate();
  const checking = useChecking((s) => s.on);
  const stage = updateStage(data, checking);
  const n = data ? pendingCount(data) : 0;
  const unavailable = !!data && !data.available;
  const look: Record<UpdateStage, { icon: ReactNode; label: string; title: string }> = {
    idle: { icon: <Download size={15} />, label: "", title: data && !data.available ? `Update Hivemind (not available here: ${data.reason})` : "Check for updates" },
    checking: { icon: SPIN, label: "Checking", title: "Checking for updates" },
    update: { icon: <Download size={15} />, label: n > 0 ? `Update (${n})` : "Update", title: "Update Hivemind. It builds in the background while you keep working." },
    restart: { icon: <RotateCw size={15} />, label: "Restart", title: "Python files changed since this window started. Click to restart." },
    building: { icon: SPIN, label: "Building", title: "Hivemind is building the update. Click to see the log." },
    built: { icon: <Check size={15} />, label: "Restart to update", title: "The new version is built. Click to install it and restart." },
    installing: { icon: SPIN, label: "Installing", title: "Hivemind is installing the update. Click to see the log." },
    restarting: { icon: SPIN, label: "Restarting", title: "Hivemind is restarting. Click to see the log." },
    failed: { icon: <TriangleAlert size={15} />, label: "Update failed", title: "The last update failed. Click to see the log and try again." },
  };
  const { icon, label, title } = look[stage];
  const onClick = () => {
    if (data && (stage === "building" || stage === "installing" || stage === "restarting" || stage === "failed")) void showUpdateLog(data);
    else if (data && stage === "built") void restartToUpdate(data);
    else if (data && stage === "restart") void restartOnly(data);
    else void checkAndUpdate(data);
  };
  const busy = stage === "building" || stage === "installing" || stage === "restarting" || stage === "checking";
  return (
    <button
      className={`btn ghost sm update-btn ${busy ? "running" : ""} ${stage === "failed" ? "failed" : ""}`}
      onClick={onClick}
      title={title}
      aria-label={label ? undefined : "Check for updates"}
      style={{
        color: stage === "failed" ? "var(--danger)" : busy || stage === "built" || stage === "update" || stage === "restart" ? "var(--accent)" : undefined,
        opacity: unavailable && stage === "idle" ? 0.55 : undefined,
      }}
    >
      {icon}
      {label && <span>{label}</span>}
    </button>
  );
}

export function CaptionStrip() {
  const { slug, setPalette } = useApp(useShallow((s) => ({ slug: s.slug, setPalette: s.setPalette })));
  const { data: ov } = useOverview(slug);
  const { open, setOpen } = useNavDrawer();

  return (
    <header className="caption" data-tauri-drag-region>
      <button type="button" className="caption-menu btn ghost sm" aria-expanded={open} aria-controls="nav-drawer" title="Menu" onClick={() => setOpen(!open)}>
        <MenuIcon size={15} aria-hidden="true" />
        <span>Menu</span>
      </button>
      <button type="button" className="caption-ws" onClick={() => setPalette("workspaces")} title="Switch workspace (Ctrl+O)">
        <IconSwitcher size={14} />
        <span className="truncate">{ov?.workspace.name ?? (slug ? "…" : "No workspace open")}</span>
        <IconChevronDown size={12} />
      </button>
      <div className="caption-gap" data-tauri-drag-region />
      <button type="button" className="caption-search" onClick={() => setPalette("commands")} title="Command palette (Ctrl+K)">
        <Search size={13} />
        <span className="grow">Search commands, tasks and workspaces</span>
        <kbd>Ctrl K</kbd>
      </button>
      <div className="caption-gap" data-tauri-drag-region />
      <div className="caption-right">
        <LivePill />
        <AccountChip />
        <UpdateButton />
        {inTauri() && <WindowControls />}
      </div>
    </header>
  );
}
