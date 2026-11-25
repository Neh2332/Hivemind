import { CircleStop, Eraser, MessageSquare, OctagonX, Pause, Play, SquareTerminal, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { BeeAvatar } from "@/components/BeeAvatar";
import { useContextMenu } from "@/components/ContextMenu";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { SplitView } from "@/components/SplitView";
import { Status } from "@/components/Status";
import { api, ws } from "@/lib/api";
import { emit } from "@/lib/bus";
import { confirm } from "@/lib/dialogs";
import { timeAgo } from "@/lib/format";
import { keysFor, useOverview, useShells, useWatchNotes } from "@/lib/queries";
import { errorText, run } from "@/lib/toast";
import type { Agent, Overview, Shell } from "@/lib/types";
import { useApp } from "@/store";
import { ShellPanel } from "./team/ShellPanel";
import { clearShells, copyCommand, removeShell, SHELL_STATUS, sortShells, stopShell } from "./team/shells";
import { setWatcher, watcherLook } from "./team/watcher";
import "./TeamView.css";

function Bee({ agent }: { agent: Agent }) {
  return (
    <span className="team-bee" aria-hidden="true">
      <BeeAvatar agent={agent} />
    </span>
  );
}

function TaskButton({ task, ghost }: { task: number; ghost?: boolean }) {
  const showTask = useApp((s) => s.showTask);
  const setView = useApp((s) => s.setView);
  return (
    <button
      type="button"
      className={`btn sm${ghost ? " ghost" : ""}`}
      onClick={() => {
        setView("board");
        showTask(task);
      }}
    >
      Task #{task}
    </button>
  );
}

function LiveCard({ agent, slug }: { agent: Agent; slug: string }) {
  const stop = async () => {
    const ok = await confirm({
      title: `Stop ${agent.name}?`,
      body: "Its next action is refused and it is told to stop and report back. The rest of the run keeps going.",
      confirmLabel: "Stop agent",
      tone: "danger",
    });
    if (ok) await run(() => api().post(`${ws(slug)}/agents/${encodeURIComponent(agent.id)}/stop`), { failed: `Couldn't stop ${agent.name}`, invalidate: keysFor(slug, "agents", "overview") });
  };
  return (
    <li className={`live-card card ${agent.status}`}>
      <div className="team-row-head">
        <Bee agent={agent} />
        <div className="team-who">
          <div className="team-name-line">
            <h3 className="team-name truncate">{agent.name}</h3>
            {agent.worker && <span className="badge info">worker · {agent.model}</span>}
            {!agent.worker && agent.agent_type && agent.kind === "subagent" && <span className="badge">{agent.agent_type}</span>}
          </div>
          <div className="muted truncate" title={agent.description}>
            {agent.description || (agent.kind === "manager" ? "Talking with you" : "Subagent")}
          </div>
        </div>
        <Status status={agent.status} kind="agent" />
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
      <div className="team-actions">
        <span className="muted grow">{timeAgo(agent.last_ts)}</span>
        {agent.task && <TaskButton task={agent.task} />}
        {agent.kind === "subagent" && agent.status === "working" && (
          <button type="button" className="btn sm danger" aria-label={`Stop ${agent.name}`} onClick={() => void stop()}>
            <CircleStop size={13} aria-hidden="true" /> Stop
          </button>
        )}
        {agent.kind === "manager" && (
          <button type="button" className="btn sm" onClick={() => emit("terminal:focus")} title="Open Claude (Ctrl+`)">
            <MessageSquare size={13} aria-hidden="true" /> Open Claude
          </button>
        )}
      </div>
    </li>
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
  if (ok) await run(() => api().post(`${ws(slug)}/manager/model`, { model }), { failed: `Couldn't switch the manager to ${name}`, invalidate: keysFor(slug, "team", "overview", "agents") });
}

function TeamRow({ agent, slug }: { agent: Agent; slug: string }) {
  const runs = (agent.runs_today.chat ?? 0) + (agent.runs_today.work ?? 0) + (agent.runs_today.deep ?? 0);
  const verb = agent.paused ? "Resume" : "Pause";
  return (
    <li className="team-row card">
      <div className="team-row-head">
        <Bee agent={agent} />
        <div className="team-who">
          <h3 className="team-name truncate">{agent.name}</h3>
          <div className="muted mono team-id truncate">{agent.id}</div>
        </div>
        <Status status={agent.paused ? "paused" : agent.status} kind="agent" />
      </div>
      <div className="team-row-meta">
        <span className="truncate" title={agent.activity}>
          {agent.activity || <span className="muted">No recent action</span>}
        </span>
        <span className="muted">
          {runs} {runs === 1 ? "run" : "runs"} today
        </span>
      </div>
      <div className="team-actions">
        {agent.task ? <TaskButton task={agent.task} ghost /> : <span className="muted grow">No task</span>}
        <div className="grow" />
        <button
          type="button"
          className="btn ghost sm"
          aria-label={`${verb} ${agent.name}`}
          onClick={() => void run(() => api().post(`${ws(slug)}/agents/${agent.id}/pause`, { paused: !agent.paused }), { failed: `Couldn't ${verb.toLowerCase()} ${agent.name}`, invalidate: keysFor(slug, "agents", "team") })}
          title="Paused agents get no new delegation and their tool calls are blocked"
        >
          {agent.paused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />} {verb}
        </button>
      </div>
    </li>
  );
}

function TeamOverview({ ov, slug }: { ov: Overview; slug: string }) {
  const live = ov.agents.filter((a) => a.kind === "subagent" || (a.kind === "manager" && a.status === "working"));
  const team = ov.agents.filter((a) => a.kind === "team");
  const manager = ov.agents.find((a) => a.kind === "manager");
  return (
    <div className="view-body">
      {ov.team_errors.length > 0 && (
        <div role="alert" className="hv-pane team-errors">
          <b>team.yaml has errors</b>
          <ul>
            {ov.team_errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </div>
      )}
      <section aria-labelledby="team-working">
        <h2 id="team-working">Working now</h2>
        {live.length === 0 ? (
          <EmptyState
            title="Nobody is working"
            body="Ask Claude for something, and every subagent it starts shows up here while it runs."
            action={{ label: "Talk to Claude", keys: "Ctrl+`", onClick: () => emit("terminal:focus") }}
          />
        ) : (
          <ul className="live-grid" aria-label="Working now">
            {live.map((a) => (
              <LiveCard key={a.id} agent={a} slug={slug} />
            ))}
          </ul>
        )}
      </section>

      {manager && (
        <section aria-labelledby="team-manager">
          <h2 id="team-manager">Manager</h2>
          <div className="card team-manager">
            <Bee agent={manager} />
            <div className="team-who">
              <div>
                <b>Manager</b> <span className="muted">· Claude {ov.manager_model}, high effort · rules in CLAUDE.local.md</span>
              </div>
              <div className="muted truncate">{manager.activity || "Waiting for you"}</div>
            </div>
            <Status status={manager.status} kind="agent" />
            <div className="team-actions">
              <button
                type="button"
                className="btn sm"
                onClick={() => void switchManager(slug, ov.manager_model === "opus" ? "sonnet" : "opus")}
                title={ov.manager_model === "opus" ? "Run the manager on Sonnet as a front desk that hands hard work to Opus" : "Run the manager on Opus at high effort"}
              >
                Use {ov.manager_model === "opus" ? "Sonnet" : "Opus"}
              </button>
              <button type="button" className="btn sm" onClick={() => emit("terminal:focus")} title="Open Claude (Ctrl+`)">
                Open Claude
              </button>
            </div>
          </div>
        </section>
      )}

      <section aria-labelledby="team-agents">
        <h2 id="team-agents">
          Team agents <span className="muted">(team.yaml)</span>
        </h2>
        {team.length === 0 ? (
          <EmptyState
            title="No team agents"
            body={
              <>
                The manager uses the built-in helpers (intern, ask, architect) and temporary workers. Add agents to <code>.hivemind/team.yaml</code>, or ask Claude to set up a team.
              </>
            }
          />
        ) : (
          <ul className="team-list" aria-label="Team agents">
            {team.map((a) => (
              <TeamRow key={a.id} agent={a} slug={slug} />
            ))}
          </ul>
        )}
      </section>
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
    <li>
      <button
        type="button"
        className={`list-item shell-row ${shell.status}${active ? " active" : ""}`}
        aria-current={active ? "true" : undefined}
        onClick={onOpen}
        onContextMenu={onMenu}
        onKeyDown={(e) => {
          if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) onMenu(e);
        }}
        title={`${shell.title}\n${shell.command}`}
      >
        <SquareTerminal size={15} className="shell-icon" aria-hidden="true" />
        <span className="team-who">
          <span className="truncate">{shell.title}</span>
          <span className="muted truncate shell-sub">{[shell.label, shell.agent === "manager" ? "" : shell.agent, timeAgo(shell.started)].filter(Boolean).join(" · ")}</span>
        </span>
        <span className={`badge ${st.tone}`}>
          {st.symbol} {st.word}
        </span>
      </button>
    </li>
  );
}

export function TeamView() {
  const slug = useApp((s) => s.slug)!;
  const { data: ov, isError, error, refetch } = useOverview(slug);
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

  if (!ov)
    return (
      <div className="view">
        <PageHeader title="Team" />
        <div className="view-body">
          {isError ? (
            <div role="alert" className="hv-pane team-error">
              <p>Couldn't load the team. {errorText(error)}</p>
              <button type="button" className="btn" onClick={() => void refetch()}>
                Try again
              </button>
            </div>
          ) : (
            <div className="team-loading" aria-busy="true">
              <span className="sr-only">Loading Team…</span>
              <div className="spinner" aria-hidden="true" />
            </div>
          )}
        </div>
      </div>
    );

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
    if (ok) await run(() => api().post(`${ws(slug)}/control/stop-run`), { failed: "Couldn't stop the run", invalidate: keysFor(slug, "overview", "agents") });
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
  const watcher = watchData ? watcherLook(watchData.enabled) : null;

  return (
    <div className="view">
      <PageHeader
        title="Team"
        actions={
          <div className="team-actions">
            {watchData && watcher && (
              <button
                type="button"
                role="switch"
                aria-checked={watchData.enabled}
                className={`badge watcher-switch ${watcher.tone}`}
                onClick={() => void setWatcher(slug, !watchData.enabled)}
                title={watchData.enabled ? "Hivemind's watcher is on. Click to turn it off." : "Hivemind's watcher is off. Click to turn it on."}
              >
                <span aria-hidden="true">{watcher.symbol}</span> {watcher.word}
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={() => void run(() => api().post(`${ws(slug)}/control/pause`, { paused: !ov.paused }), { failed: ov.paused ? "Couldn't resume the workspace" : "Couldn't pause the workspace", invalidate: keysFor(slug, "overview", "agents") })}
              title="Paused workspaces take no new delegation or tasks"
            >
              {ov.paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />} {ov.paused ? "Resume workspace" : "Pause workspace"}
            </button>
            <button type="button" className="btn danger" onClick={() => void stopRun()} disabled={!ov.agents.some((a) => a.status === "working")}>
              <OctagonX size={14} aria-hidden="true" /> Stop run
            </button>
          </div>
        }
      />
      <SplitView id="team" className="team-split" defaultWidth={290} min={220}>
        <nav className="team-side" aria-label="Team and shells">
          <button type="button" className={`list-item${sel === "overview" ? " active" : ""}`} aria-current={sel === "overview" ? "true" : undefined} onClick={pickOverview}>
            <Users size={15} aria-hidden="true" />
            <span className="grow">Team overview</span>
            {live.length > 0 && <span className="badge accent">{live.length} working</span>}
          </button>
          <div className="team-side-head">
            <h2 className="section-title grow">Shells</h2>
            <span className="muted">{runningCount} running</span>
            <button
              type="button"
              className="btn ghost icon sm"
              onClick={() => void clearShells(slug)}
              disabled={endedCount === 0}
              title="Remove every shell that has ended from the list"
              aria-label="Clear ended shells"
            >
              <Eraser size={13} aria-hidden="true" />
            </button>
          </div>
          {shells.length === 0 ? (
            <p className="muted team-side-empty">Shells Claude starts in the background show up here while they run: dev servers, Metro, workers, databases and emulators.</p>
          ) : (
            <ul className="shell-list" aria-label="Shells">
              {shells.map((s) => (
                <ShellRow key={s.id} shell={s} active={sel === s.id} onOpen={() => setSel(s.id)} onMenu={shellMenu(s)} />
              ))}
            </ul>
          )}
        </nav>
        <div className="team-main">{current ? <ShellPanel key={current.id} slug={slug} shell={current} onRemoved={pickOverview} /> : <TeamOverview ov={ov} slug={slug} />}</div>
      </SplitView>
      {menu.element}
    </div>
  );
}
