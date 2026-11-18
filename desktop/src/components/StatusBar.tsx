import { Bot, Cpu, GitBranch, Hexagon, Pause, Radio, ShieldAlert, SquareCheckBig, Wrench } from "lucide-react";
import { useEffect, useState } from "react";
import { syncKind, syncWords, useGitSync } from "@/lib/gitsync";
import { stream } from "@/lib/stream";
import { untilText, useAutoApprove, useOverview } from "@/lib/queries";
import { AUTOPILOT_LOOK, lookOf, useAutopilot, useToolkit } from "@/lib/toolkit";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";

const CONTEXT_LIMIT = 300_000;

export function StatusBar({ version }: { version?: string }) {
  const { slug, setView, setPalette, remoteControl, setRemoteControl } = useApp(useShallow((s) => ({ slug: s.slug, setView: s.setView, setPalette: s.setPalette, remoteControl: s.remoteControl, setRemoteControl: s.setRemoteControl })));
  const setToolsOpen = useApp((s) => s.setToolsOpen);
  const { data: ov } = useOverview(slug);
  const { data: kit } = useToolkit(slug);
  const { data: ap } = useAutopilot(slug);
  const auto = useAutoApprove();
  const { data: sync } = useGitSync(slug ?? "", "", 10_000);
  const syncShown = sync && ["ahead", "behind", "diverged", "unpublished", "gone"].includes(syncKind(sync)) ? syncWords(sync) : null;
  const apLook = lookOf(AUTOPILOT_LOOK, ap?.state ?? "off");
  const [live, setLive] = useState(stream().connected);
  useEffect(() => stream().onStatus(setLive), []);

  const working = ov?.agents.filter((a) => a.status === "working").length ?? 0;
  const ctx = ov?.context_tokens ?? null;
  const ctxPct = ctx ? Math.round((ctx / CONTEXT_LIMIT) * 100) : 0;

  return (
    <footer className="statusbar">
      <button className="item accent" onClick={() => setPalette("workspaces")} title="Switch workspace">
        <Hexagon size={12} strokeWidth={2.5} />
        {ov?.workspace.name ?? "Hivemind"}
      </button>
      {ov?.branch && (
        <button className="item" onClick={() => setView("git")} title="Source control">
          <GitBranch size={12} />
          {ov.branch}
        </button>
      )}
      {sync && syncShown && (
        <button className={`item ${syncKind(sync) === "diverged" ? "warn" : ""}`} onClick={() => setView("git")} title={syncShown.detail}>
          {syncShown.symbol} {syncShown.word}
        </button>
      )}
      {ov && (
        <span className="item" title="Manager model">
          <Cpu size={12} />
          {ov.manager_model}
        </span>
      )}
      {ctx !== null && (
        <span className={`item ${ctxPct >= 83 ? "warn" : ""}`} title="Manager context used (compaction runs near the limit)">
          {Math.round(ctx / 1000)}k / {CONTEXT_LIMIT / 1000}k
        </span>
      )}
      {ov && (
        <button className="item" onClick={() => setView("team")} title="Agents working right now">
          <Bot size={12} />
          {working ? `${working} working` : "idle"}
        </button>
      )}
      <div className="spacer" />
      {slug && ap?.on && (
        <button className={`item ${ap.state === "open" ? "bad" : ap.state === "waiting" ? "warn" : ""}`} onClick={() => setView("build")} title="Autopilot is on. Open the Build view.">
          <Bot size={12} /> Autopilot: {apLook.symbol} {apLook.word}
        </button>
      )}
      {auto.isError ? (
        <button className="item warn" onClick={() => setView("security")} title="Open Security">
          ? Auto-approve status unknown
        </button>
      ) : auto.data?.on ? (
        <button className="item bad" onClick={() => setView("security")} title="Auto-approve is on. Open Security.">
          ⚠ Auto-approve until {untilText(auto.data.until)}
        </button>
      ) : null}
      {slug && kit && (
        <button className={`item ${kit.summary.missing ? "warn" : ""}`} onClick={() => setToolsOpen(true)} title="Environment and tools status">
          <Wrench size={12} /> {kit.summary.missing ? `✗ Tools: ${kit.summary.missing} missing` : "✓ Tools ready"}
        </button>
      )}
      {ov?.paused && (
        <span className="item warn" title="New delegation is paused">
          <Pause size={12} /> paused
        </span>
      )}
      {ov && ov.approvals > 0 && (
        <button className="item warn" onClick={() => setView("review")} title="Approvals waiting">
          <SquareCheckBig size={12} /> {ov.approvals} approval{ov.approvals === 1 ? "" : "s"}
        </button>
      )}
      {ov && ov.open_security > 0 && (
        <button className="item bad" onClick={() => setView("security")} title="Open security items">
          <ShieldAlert size={12} /> {ov.open_security}
        </button>
      )}
      <button
        className={`item ${remoteControl ? "warn" : ""}`}
        onClick={() => setRemoteControl(!remoteControl)}
        title={remoteControl ? "Remote Control is on for new Claude chats: continue them from the Claude app on your phone" : "Turn on Remote Control for new Claude chats"}
      >
        <Radio size={12} /> {remoteControl ? "Remote on" : "Remote off"}
      </button>
      <span className="item" title={live ? "Live updates connected" : "Reconnecting to Hivemind's local server"}>
        <span className={`status-dot ${live ? "ok" : "bad"}`} />
        {live ? "Live" : "Offline"}
      </span>
      {version && <span className="item muted">v{version}</span>}
    </footer>
  );
}
