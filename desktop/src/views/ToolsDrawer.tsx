import { Download, ExternalLink, LogIn, RefreshCw, RotateCw } from "lucide-react";
import { useState } from "react";
import { Drawer } from "@/components/shell/Drawer";
import { emit } from "@/lib/bus";
import { openExternal } from "@/lib/open";
import { CLAUDE_SETUP_URL, type StatusLook, TOOL_LOOK, installTool, lookOf, recheckTools, setToolEnabled, signInGitHub, useToolkit } from "@/lib/toolkit";
import type { ToolRow } from "@/lib/types";
import "./BuildView.css";

const NOT_INSTALLED: StatusLook = { symbol: "○", word: "Not installed", tone: "info" };

const toolLook = (t: ToolRow): StatusLook => (t.optional && t.state === "missing" ? NOT_INSTALLED : lookOf(TOOL_LOOK, t.state));

function ToolActions({ slug, t }: { slug: string; t: ToolRow }) {
  return (
    <div className="row tool-actions">
      {t.installable && t.state === "missing" && (
        <button className="btn sm" onClick={() => void installTool(slug, t)} aria-label={`Install ${t.label}`} title={`Install ${t.label} in a terminal tab`}>
          <Download size={13} aria-hidden="true" /> Install
        </button>
      )}
      {t.id === "gh" && t.state === "needs sign-in" && (
        <button className="btn sm" onClick={() => void signInGitHub(slug)} aria-label={`Sign in to ${t.label}`}>
          <LogIn size={13} aria-hidden="true" /> Sign in
        </button>
      )}
      {t.id === "claude" && t.state === "missing" && (
        <button className="btn sm" onClick={() => void openExternal(CLAUDE_SETUP_URL)}>
          <ExternalLink size={13} aria-hidden="true" /> Get Claude Code
        </button>
      )}
      {t.toggle && (
        <button
          className="btn sm"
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
  const { data, isLoading, error, refetch } = useToolkit(slug);
  const [busy, setBusy] = useState(false);

  const recheck = async () => {
    setBusy(true);
    await recheckTools(slug);
    setBusy(false);
  };

  return (
    <Drawer open id="tools-drawer" title="Environment and tools" onClose={onClose}>
      <p className="tools-meta">
        {data ? (
          <span>
            {data.summary.ready} ready, {data.summary.missing} missing
          </span>
        ) : null}
        <span>Installs run only when you click, in a terminal tab you can watch.</span>
      </p>
      {isLoading && (
        <div aria-busy="true">
          <span className="sr-only">Loading the tools…</span>
          <div className="spinner" />
        </div>
      )}
      {error && (
        <div className="build-error" role="alert">
          <span>Couldn't load the tools list. Hivemind's server didn't answer; try again in a few seconds.</span>
          <button className="btn sm" onClick={() => void refetch()}>
            Try again
          </button>
        </div>
      )}
      {data && (
        <ul className="tools-list">
          {data.tools.map((t) => {
            const look = toolLook(t);
            return (
              <li
                key={t.id}
                className="tool-row card"
                data-testid={`tool-${t.id}`}
                aria-labelledby={`tool-${t.id}-name`}
                aria-describedby={t.detail ? `tool-${t.id}-hint` : undefined}
              >
                <div className="row tool-head">
                  <h3 id={`tool-${t.id}-name`} className="tool-name">
                    {t.label}
                  </h3>
                  <span className={`badge ${look.tone}`}>
                    {look.symbol} {look.word}
                  </span>
                  {t.version && <span className="mono muted tool-version">{t.version}</span>}
                  <div className="grow" />
                  <ToolActions slug={slug} t={t} />
                </div>
                <div className="muted">{t.purpose}</div>
                {t.detail && (
                  <div id={`tool-${t.id}-hint`} className="hint selectable">
                    {t.detail}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="tools-footer">
        <button className="btn" onClick={() => void recheck()} disabled={busy} title="Detect the tools again and update this workspace's setup">
          <RefreshCw size={14} aria-hidden="true" /> Re-check
        </button>
        {data?.restart_needed && (
          <button className="btn primary" onClick={() => emit("terminal:restart", { fresh: false })} title="Claude loads tool changes when it starts">
            <RotateCw size={14} aria-hidden="true" /> Restart Claude to load changes
          </button>
        )}
      </div>
    </Drawer>
  );
}
