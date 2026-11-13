import { Bell, ChevronDown, Copy, Download, LoaderCircle, Minus, Moon, PanelBottom, PanelRight, Search, Square, Sun, TriangleAlert, X } from "lucide-react";
import { useEffect, useState } from "react";
import { inTauri } from "@/lib/connection";
import { useAppUpdate, useOverview } from "@/lib/queries";
import { showUpdateLog, startUpdate, UPDATE_COMMAND } from "@/lib/update";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";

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

function UpdateButton() {
  const { data } = useAppUpdate();
  const running = !!data?.running;
  const failed = !running && data?.exit_code != null && data.exit_code !== 0;
  const title = running
    ? "Hivemind is updating. It closes and reopens by itself when the new version is installed. Click to see the log."
    : failed
      ? "The last update failed. Click to see the log and try again."
      : data && !data.available
        ? `Update Hivemind (not available here: ${data.reason})`
        : `Update Hivemind (runs ${UPDATE_COMMAND} and restarts the app)`;
  const onClick = () => {
    if (data && (running || failed)) void showUpdateLog(data);
    else void startUpdate(data);
  };
  return (
    <button
      className={`btn ghost sm update-btn ${running ? "running" : ""} ${failed ? "failed" : ""}`}
      onClick={onClick}
      title={title}
      aria-label={running ? "Updating Hivemind" : failed ? "Hivemind update failed" : "Update Hivemind"}
      style={{ color: failed ? "var(--danger)" : running ? "var(--accent)" : undefined, opacity: data && !data.available && !running ? 0.55 : undefined }}
    >
      {running ? <LoaderCircle size={15} className="spin" /> : failed ? <TriangleAlert size={15} /> : <Download size={15} />}
      {running && <span>Updating</span>}
      {failed && <span>Update failed</span>}
    </button>
  );
}

export function TitleBar() {
  const { slug, setPalette, theme, setTheme, panelMode, setPanelMode, setView } = useApp(useShallow((s) => ({ slug: s.slug, setPalette: s.setPalette, theme: s.theme, setTheme: s.setTheme, panelMode: s.panelMode, setPanelMode: s.setPanelMode, setView: s.setView })));
  const { data: ov } = useOverview(slug);
  const waiting = ov ? ov.needs_you.length + (ov.open_security ? 1 : 0) : 0;
  const dark = theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);

  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="brand" data-tauri-drag-region>
        <img src="/logo.png" alt="" draggable={false} />
        <span data-tauri-drag-region>Hivemind</span>
      </div>
      <button className="ws-switch" onClick={() => setPalette("workspaces")} title="Switch workspace (Ctrl+O)">
        <span className="truncate">{ov?.workspace.name ?? (slug ? "…" : "No workspace open")}</span>
        <ChevronDown size={14} />
      </button>
      <button className="search" onClick={() => setPalette("commands")} title="Command palette (Ctrl+K)">
        <Search size={13} />
        <span className="grow">Search commands, tasks and workspaces</span>
        <kbd>Ctrl K</kbd>
      </button>
      <div className="right">
        <UpdateButton />
        {slug && (
          <button
            className="btn ghost icon sm"
            onClick={() => setView("review")}
            title={waiting ? `${waiting} thing(s) waiting for you` : "Nothing is waiting for you"}
            aria-label="Waiting for you"
            style={{ color: waiting ? "var(--accent)" : undefined, position: "relative" }}
          >
            <Bell size={15} />
            {waiting > 0 && (
              <span style={{ position: "absolute", top: 1, right: 1, width: 7, height: 7, borderRadius: 7, background: "var(--accent)" }} />
            )}
          </button>
        )}
        <button
          className="btn ghost icon sm"
          onClick={() => setPanelMode(panelMode === "bottom" ? "right" : "bottom")}
          title={panelMode === "bottom" ? "Move Claude to the right" : "Move Claude to the bottom"}
          aria-label="Move Claude panel"
        >
          {panelMode === "bottom" ? <PanelRight size={15} /> : <PanelBottom size={15} />}
        </button>
        <button className="btn ghost icon sm" onClick={() => setTheme(dark ? "light" : "dark")} title="Toggle theme" aria-label="Toggle theme">
          {dark ? <Sun size={15} /> : <Moon size={15} />}
        </button>
        {inTauri() && <WindowControls />}
      </div>
    </header>
  );
}
