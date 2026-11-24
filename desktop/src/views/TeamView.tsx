import { PageHeader } from "@/components/shell/PageHeader";
import { CircleStop, Eraser, MessageSquare, OctagonX, Pause, Play, SquareTerminal, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { useContextMenu } from "@/components/ContextMenu";
import { SplitView } from "@/components/SplitView";
import { api, ws } from "@/lib/api";
import { emit } from "@/lib/bus";
import { confirm } from "@/lib/dialogs";
import { AGENT_COLORS, AGENT_STATUS_TONE, initials, timeAgo } from "@/lib/format";
import { keysFor, useOverview, useShells, useWatchNotes } from "@/lib/queries";
import { run } from "@/lib/toast";
import type { Agent, Overview, Shell } from "@/lib/types";
import { useApp } from "@/store";
import { ShellPanel } from "./team/ShellPanel";
import { clearShells, copyCommand, removeShell, SHELL_STATUS, sortShells, stopShell } from "./team/shells";
import { setWatcher, watcherLook } from "./team/watcher";
import "./TeamView.css";

function Avatar({ agent }: { agent: Agent }) {
  const color = AGENT_COLORS[agent.color] ?? "var(--accent)";
  const working = agent.status === "working";
  return (
    <span className={`hex-avatar ${working ? "working" : ""}`} style={{ color, borderColor: color }}>
      {agent.kind === "manager" ? "M" : initials(agent.name)}
    </span>
  );
}

function LiveCard({ agent, slug }: { agent: Agent; slug: string }) {
  const showTask = useApp((s) => s.showTask);
  const setView = useApp((s) => s.setView);
  const stop = async () => {
    const ok = await confirm({
      title: `Stop ${agent.name}?`,
      body: "Its next action is refused and it is told to stop and report back. The rest of the run keeps going.",
      confirmLabel: "Stop agent",
      tone: "danger",
    });
    if (ok) await run(() => api().post(`${ws(slug)}/agents/${encodeURIComponent(agent.id)}/stop`), { invalidate: keysFor(slug, "agents", "overview") });
  };
  return (
    <div className={`live-card card ${agent.status}`}>
      <div className="row">
        <Avatar agent={agent} />
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 6 }}>
            <b className="truncate">{agent.name}</b>
            {agent.worker && <span className="badge info">worker · {agent.model}</span>}
            {!agent.worker && agent.agent_type && agent.kind === "subagent" && <span className="badge">{agent.agent_type}</span>}
          </div>
          <div className="muted truncate" title={agent.description}>
            {agent.description || (agent.kind === "manager" ? "Talking with you" : "Subagent")}
          </div>
        </div>
        <span className={`badge ${AGENT_STATUS_TONE[agent.status] ?? ""}`}>
          {agent.status === "working" && <span className="status-dot busy" />}
          {agent.status}
        </span>
      </div>
      <div className="live-activity mono truncate" title={agent.activity}>
        {agent.activity || "…"}
      </div>
      {agent.recent.length > 1 && (
        <ul className="live-recent">
          {agent.recent
            .slice(-4, -1)
            .reverse()
            .map((r, i) => (
              <li key={i} className="truncate">
                {r}
              </li>
            ))}
        </ul>
      )}
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <span className="muted grow">{timeAgo(agent.last_ts)}</span>
        {agent.task && (
          <button
            className="btn sm"
            onClick={() => {
              setView("board");
              showTask(agent.task);
            }}
          >
            Task #{agent.task}
          </button>
        )}
        {agent.kind === "subagent" && agent.status === "working" && (
          <button className="btn sm danger" onClick={() => void stop()}>
            <CircleStop size={13} /> Stop
          </button>
        )}
        {agent.kind === "manager" && (
          <button className="btn sm" onClick={() => emit("terminal:focus")}>
            <MessageSquare size={13} /> Open Claude
          </button>
        )}
      </div>
    </div>
  );
}

async function switchManager(slug: string, model: "opus" | "sonnet") {
  const name = model === "opus" ? "Opus" : "Sonnet";
  const ok = await confirm({
    title: `Run the manager on ${name}?`,
    body:
      model === "opus"
        ? "Opus at high effort reads every message and plans itself. It uses more of your Opus allowance."
        : "Sonnet reads every message as the front desk and sends planning and hard questions to Opus helpers. It saves Opus usage.",
    confirmLabel: `Use ${name}`,
  });
  if (ok) await run(() => api().post(`${ws(slug)}/manager/model`, { model }), { invalidate: keysFor(slug, "team", "overview", "agents") });
}

function TeamOverview({ ov, slug }: { ov: Overview; slug: string }) {
  const showTask = useApp((s) => s.showTask);
  const setView = useApp((s) => s.setView);
  const live = ov.agents.filter((a) => a.kind === "subagent" || (a.kind === "manager" && a.status === "working"));
  const team = ov.agents.filter((a) => a.kind === "team");
  const manager = ov.agents.find((a) => a.kind === "manager");
  return (
    <div className="view-body pad">
      {ov.team_errors.length > 0 && (
        <div className="card pad" style={{ borderColor: "var(--danger)", marginBottom: 16 }}>
          <b>team.yaml has errors</b>
          <ul>{ov.team_errors.map((e) => <li key={e}>{e}</li>)}</ul>
        </div>
      )}
      <h3 className="section-title">Working now</h3>
      {live.length === 0 ? (
        <div className="card team-idle">
          <span className="muted">Nobody is working. Ask Claude for something and every subagent it starts shows up here while it runs.</span>
          <button className="btn primary sm" onClick={() => emit("terminal:focus")}>
            Talk to Claude
          </button>
        </div>
      ) : (
        <div className="live-grid">
          {live.map((a) => (
            <LiveCard key={a.id} agent={a} slug={slug} />
          ))}
        </div>
      )}

      <h3 className="section-title" style={{ marginTop: 24 }}>
        Manager
      </h3>
      {manager && (
        <div className="card row" style={{ padding: 12 }}>
          <Avatar agent={manager} />
          <div className="grow">
            <b>Manager</b> <span className="muted">· Claude {ov.manager_model}, high effort · rules in CLAUDE.local.md</span>
            <div className="muted truncate">{manager.activity || "Waiting for you"}</div>
          </div>
          <span className={`badge ${AGENT_STATUS_TONE[manager.status] ?? ""}`}>{manager.status}</span>
          <button
            className="btn sm"
            onClick={() => void switchManager(slug, ov.manager_model === "opus" ? "sonnet" : "opus")}
            title={ov.manager_model === "opus" ? "Run the manager on Sonnet as a front desk that hands hard work to Opus" : "Run the manager on Opus at high effort"}
          >
            Use {ov.manager_model === "opus" ? "Sonnet" : "Opus"}
          </button>
          <button className="btn sm" onClick={() => emit("terminal:focus")}>
            Open Claude
          </button>
        </div>
      )}

      <h3 className="section-title" style={{ marginTop: 24 }}>
        Team agents <span className="muted">(team.yaml)</span>
      </h3>
      {team.length === 0 ? (
        <div className="muted">
          No team agents. The manager uses the built-in helpers (intern, ask, architect) and temporary workers. Add agents to{" "}
          <code>.hivemind/team.yaml</code> or ask Claude to set up a team.
        </div>
      ) : (
        <div className="card" style={{ overflow: "hidden" }}>
          <table className="table">
            <thead>
              <tr>
                <th>Agent</th>
                <th>Status</th>
                <th>Task</th>
                <th>Last action</th>
                <th>Runs today</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {team.map((a) => (
                <tr key={a.id}>
                  <td>
                    <div className="row">
                      <Avatar agent={a} />
                      <div>
                        <b>{a.name}</b>
                        <div className="muted mono" style={{ fontSize: 11 }}>
                          {a.id}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <span className={`badge ${AGENT_STATUS_TONE[a.status] ?? ""}`}>{a.paused ? "paused" : a.status}</span>
                  </td>
                  <td>
                    {a.task ? (
                      <button
                        className="btn ghost sm"
                        onClick={() => {
                          setView("board");
                          showTask(a.task);
                        }}
                      >
                        #{a.task}
                      </button>
                    ) : (
                      <span className="muted">none</span>
                    )}
                  </td>
                  <td className="truncate" style={{ maxWidth: 280 }}>
                    {a.activity || <span className="muted">none</span>}
                  </td>
                  <td className="muted">
                    {(a.runs_today.chat ?? 0) + (a.runs_today.work ?? 0) + (a.runs_today.deep ?? 0)}
                  </td>
                  <td style={{ textAlign: "right" }}>
                    <button
                      className="btn ghost sm"
                      onClick={() => void run(() => api().post(`${ws(slug)}/agents/${a.id}/pause`, { paused: !a.paused }), { invalidate: keysFor(slug, "agents", "team") })}
                      title="Paused agents get no new delegation and their tool calls are blocked"
                    >
                      {a.paused ? <Play size={13} /> : <Pause size={13} />} {a.paused ? "Resume" : "Pause"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ShellRow({
  shell,
  active,
  onOpen,
  onMenu,
}: {
  shell: Shell;
  active: boolean;
  onOpen: () => void;
  onMenu: (e: React.MouseEvent | React.KeyboardEvent) => void;
}) {
  const st = SHELL_STATUS[shell.status];
  return (
    <div
      role="button"
      tabIndex={0}
      className={`list-item shell-row ${shell.status} ${active ? "active" : ""}`}
      onClick={onOpen}
      onContextMenu={onMenu}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) onMenu(e);
      }}
      title={`${shell.title}\n${shell.command}`}
    >
      <SquareTerminal size={15} className="shell-icon" />
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="truncate">{shell.title}</div>
        <div className="muted truncate" style={{ fontSize: 11 }}>
          {[shell.label, shell.agent === "manager" ? "" : shell.agent, timeAgo(shell.started)].filter(Boolean).join(" · ")}
        </div>
      </div>
      <span className={`badge ${st.tone}`}>
        {st.symbol} {st.word}
      </span>
    </div>
  );
}

export function TeamView() {
  const slug = useApp((s) => s.slug)!;
  const { data: ov, isLoading } = useOverview(slug);
  const { data: shellData } = useShells(slug);
  const { data: watchData } = useWatchNotes(slug);
  const [sel, setSel] = useState<string>("overview");
  const menu = useContextMenu();
  const shells = sortShells(shellData ?? []);
  const current = sel === "overview" ? null : (shells.find((x) => x.id === sel) ?? null);

  useEffect(() => {
    if (sel === "overview") return;
    if (shellData && !shellData.some((x) => x.id === sel)) setSel("overview");
  }, [sel, shellData]);

  if (isLoading || !ov) return <div className="empty"><div className="spinner" /></div>;

  const live = ov.agents.filter((a) => a.kind === "subagent" || (a.kind === "manager" && a.status === "working"));
  const runningCount = shells.filter((x) => x.status === "running").length;
  const endedCount = shells.length - runningCount;

  const stopRun = async () => {
    const ok = await confirm({
      title: "Stop the manager's current run?",
      body: "Every further tool call in this run is blocked and Claude is told to stop. It clears when you type to Claude again.",
      confirmLabel: "Stop run",
      tone: "danger",
    });
    if (ok) await run(() => api().post(`${ws(slug)}/control/stop-run`), { invalidate: keysFor(slug, "overview", "agents") });
  };

  const shellMenu = (s: Shell) => (e: React.MouseEvent | React.KeyboardEvent) =>
    menu.openFor(
      e,
      [
        { label: "Open", onSelect: () => setSel(s.id) },
        { label: "Copy command", onSelect: () => copyCommand(s) },
        { label: "Stop", danger: true, disabled: s.status !== "running", onSelect: () => void stopShell(slug, s) },
        {
          label: "Remove from list",
          disabled: s.status === "running",
          onSelect: () =>
            void removeShell(slug, s).then((ok) => {
              if (ok && sel === s.id) setSel("overview");
            }),
        },
      ],
      s.title,
    );

  const pickOverview = () => setSel("overview");

  return (
    <div className="view">
      <PageHeader
        title="Team"
        actions={
          <>
            <span className="muted">{ov.workspace.name}</span>
            <div className="grow" />
            {watchData && (
              <button
                type="button"
                role="switch"
                aria-checked={watchData.enabled}
                className={`badge watcher-switch ${watcherLook(watchData.enabled).tone}`}
                onClick={() => void setWatcher(slug, !watchData.enabled)}
                title={watchData.enabled ? "Hivemind's watcher is on. Click to turn it off." : "Hivemind's watcher is off. Click to turn it on."}
              >
                <span aria-hidden="true">{watcherLook(watchData.enabled).symbol}</span> {watcherLook(watchData.enabled).word}
              </button>
            )}
            <button
              className="btn"
              onClick={() => void run(() => api().post(`${ws(slug)}/control/pause`, { paused: !ov.paused }), { invalidate: keysFor(slug, "overview", "agents") })}
              title="Paused workspaces take no new delegation or tasks"
            >
              {ov.paused ? <Play size={14} /> : <Pause size={14} />} {ov.paused ? "Resume workspace" : "Pause workspace"}
            </button>
            <button className="btn danger" onClick={() => void stopRun()} disabled={!ov.agents.some((a) => a.status === "working")}>
              <OctagonX size={14} /> Stop run
            </button>
          </>
        }
      />
      <SplitView id="team" className="team-split" defaultWidth={290} min={220}>
        <nav className="team-side" aria-label="Team and shells">
          <div
            role="button"
            tabIndex={0}
            className={`list-item ${sel === "overview" ? "active" : ""}`}
            onClick={pickOverview}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                pickOverview();
              }
            }}
          >
            <Users size={15} />
            <span className="grow">Team overview</span>
            {live.length > 0 && <span className="badge accent">{live.length} working</span>}
          </div>
          <div className="team-side-head">
            <h3 className="section-title grow">Shells</h3>
            <span className="muted">{runningCount} running</span>
            <button
              className="btn ghost icon sm"
              onClick={() => void clearShells(slug)}
              disabled={endedCount === 0}
              title="Remove every shell that has ended from the list"
              aria-label="Clear ended shells"
            >
              <Eraser size={13} />
            </button>
          </div>
          {shells.length === 0 ? (
            <div className="muted team-side-empty">
              Shells Claude starts in the background show up here while they run: dev servers, Metro, workers, databases and emulators.
            </div>
          ) : (
            shells.map((s) => <ShellRow key={s.id} shell={s} active={sel === s.id} onOpen={() => setSel(s.id)} onMenu={shellMenu(s)} />)
          )}
        </nav>
        <div className="team-main">
          {current ? (
            <ShellPanel key={current.id} slug={slug} shell={current} onRemoved={pickOverview} />
          ) : (
            <TeamOverview ov={ov} slug={slug} />
          )}
        </div>
      </SplitView>
      {menu.element}
    </div>
  );
}
