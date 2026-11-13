import { Download, ExternalLink, LogIn, RefreshCw, RotateCw, X } from "lucide-react";
import { useEffect, useState } from "react";
import { emit } from "@/lib/bus";
import { openExternal } from "@/lib/open";
import { CLAUDE_SETUP_URL, TOOL_LOOK, installTool, lookOf, recheckTools, setToolEnabled, signInGitHub, useToolkit } from "@/lib/toolkit";
import type { ToolRow } from "@/lib/types";
import "./TaskDrawer.css";
import "./BuildView.css";

function ToolActions({ slug, t }: { slug: string; t: ToolRow }) {
  return (
    <div className="row tool-actions">
      {t.installable && t.state === "missing" && (
        <button className="btn sm primary" onClick={() => void installTool(slug, t)} title={`Install ${t.label} in a terminal tab`}>
          <Download size={13} /> Install
        </button>
      )}
      {t.id === "gh" && t.state === "needs sign-in" && (
        <button className="btn sm primary" onClick={() => void signInGitHub(slug)}>
          <LogIn size={13} /> Sign in
        </button>
      )}
      {t.id === "claude" && t.state === "missing" && (
        <button className="btn sm primary" onClick={() => void openExternal(CLAUDE_SETUP_URL)}>
          <ExternalLink size={13} /> Get Claude Code
        </button>
      )}
      {t.toggle && (
        <button
          className={`btn sm ${t.enabled ? "primary" : ""}`}
          onClick={() => void setToolEnabled(slug, t.id, !t.enabled)}
          aria-label={`${t.label} is ${t.enabled ? "on" : "off"}. Turn it ${t.enabled ? "off" : "on"}`}
          title={t.enabled ? "On for this workspace. Click to turn it off." : "Off for this workspace. Click to turn it on."}
        >
          {t.enabled ? "On" : "Off"}
        </button>
      )}
    </div>
  );
}

export function ToolsDrawer({ slug, onClose }: { slug: string; onClose: () => void }) {
  const { data, isLoading, error } = useToolkit(slug);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector(".modal-backdrop, .palette-backdrop")) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const recheck = async () => {
    setBusy(true);
    await recheckTools(slug);
    setBusy(false);
  };

  return (
    <aside className="drawer tools-drawer" role="dialog" aria-label="Environment and tools">
      <div className="drawer-head">
        <div className="drawer-title" style={{ padding: 0 }}>
          Environment and tools
        </div>
        <div className="grow" />
        <button className="btn ghost icon sm" onClick={onClose} aria-label="Close tools" title="Close (Esc)">
          <X size={16} />
        </button>
      </div>
      <div className="drawer-meta" style={{ paddingTop: 6 }}>
        {data ? (
          <span>
            {data.summary.ready} ready, {data.summary.missing} missing
          </span>
        ) : null}
        <span>Installs run only when you click, in a terminal tab you can watch.</span>
      </div>
      <div className="drawer-body">
        {isLoading && (
          <div className="empty">
            <div className="spinner" />
          </div>
        )}
        {error && <div className="empty">The tools list couldn't be loaded.</div>}
        {data?.tools.map((t) => {
          const look = lookOf(TOOL_LOOK, t.state);
          return (
            <div key={t.id} className="tool-row card" data-testid={`tool-${t.id}`}>
              <div className="row" style={{ gap: 8 }}>
                <b>{t.label}</b>
                <span className={`badge ${look.tone}`}>
                  {look.symbol} {look.word}
                </span>
                {t.version && <span className="mono muted tool-version">{t.version}</span>}
                <div className="grow" />
                <ToolActions slug={slug} t={t} />
              </div>
              <div className="muted">{t.purpose}</div>
              {t.detail && <div className="hint selectable">{t.detail}</div>}
            </div>
          );
        })}
      </div>
      <div className="drawer-actions">
        <button className="btn" onClick={() => void recheck()} disabled={busy} title="Detect the tools again and update this workspace's setup">
          <RefreshCw size={14} /> Re-check
        </button>
        {data?.restart_needed && (
          <button className="btn primary" onClick={() => emit("terminal:restart", { fresh: false })} title="Claude loads tool changes when it starts">
            <RotateCw size={14} /> Restart Claude to load changes
          </button>
        )}
      </div>
    </aside>
  );
}
