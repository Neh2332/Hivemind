import { CircleStop, Eraser, OctagonX, Pause, Play, SquareTerminal, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { useContextMenu } from "@/components/ContextMenu";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { SplitView } from "@/components/SplitView";
import { api, ws } from "@/lib/api";
import { emit } from "@/lib/bus";
import { confirm } from "@/lib/dialogs";
import { timeAgo } from "@/lib/format";
import { keysFor, useOverview, useShells, useWatchNotes } from "@/lib/queries";
import { errorText, run } from "@/lib/toast";
import type { Agent, Overview, Shell } from "@/lib/types";
import { useApp } from "@/store";
import { AgentAvatar, Button, Card, SegmentedControl, StatusPill, type AgentStatus, type PillStatus } from "@/ui";
import { ChannelsPanel } from "./ChannelsView";
import { agentLook, agentTask } from "./team/agentLook";
import { ShellPanel } from "./team/ShellPanel";
import { clearShells, copyCommand, removeShell, SHELL_STATUS, sortShells, stopShell } from "./team/shells";
import { setWatcher, watcherLook } from "./team/watcher";
import "./TeamView.css";

type Tab = "agents" | "channels";
type Filter = "all" | "working" | "waiting" | "done";

const PILL: Record<AgentStatus, PillStatus> = { working: "working", waiting: "needs-you", paused: "paused", done: "done", queued: "queued", idle: "queued" };

const NEW_AGENT_PROMPT = "Add a team agent to .hivemind/team.yaml. Name: ";

const roleOf = (a: Agent) => {
  if (a.kind === "manager") return "Manager";
  if (a.kind === "team") return "Team agent";
  return a.worker ? "Worker" : a.agent_type || "Subagent";
};

function TaskButton({ task }: { task: number }) {
  const showTask = useApp((s) => s.showTask);
  const setView = useApp((s) => s.setView);
  return (
    <Button
      size="sm"
      onClick={() => {
        setView("board");
        showTask(task);
      }}
    >
      Task #{task}
    </Button>
  );
}

async function stopAgent(agent: Agent, slug: string) {
  const ok = await confirm({
    title: `Stop ${agent.name}?`,
    body: "Its next action is refused and it is told to stop and report back. The rest of the run keeps going.",
    confirmLabel: "Stop agent",
    tone: "danger",
  });
  if (ok) await run(() => api().post(`${ws(slug)}/agents/${encodeURIComponent(agent.id)}/stop`), { failed: `Couldn't stop ${agent.name}`, invalidate: keysFor(slug, "agents", "overview") });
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

function AgentCard({ agent, ov, slug }: { agent: Agent; ov: Overview; slug: string }) {
  const setView = useApp((s) => s.setView);
  const look = agentLook(agent);
  const runs = (agent.runs_today.chat ?? 0) + (agent.runs_today.work ?? 0) + (agent.runs_today.deep ?? 0);
  const model = agent.model || (agent.kind === "manager" ? ov.manager_model : "");
  const verb = agent.paused ? "Resume" : "Pause";
  const context = agent.kind === "manager" && ov.context_tokens !== null ? `${Math.round(ov.context_tokens / 1000)}k` : null;
  return (
    <Card as="li" variant={look.status === "waiting" ? "attention" : "default"} className="agent-card">
      <div className="agent-head">
        <AgentAvatar name={agent.name} active={look.status === "working" || look.status === "waiting"} />
        <div className="agent-who">
          <h3 className="agent-name truncate">{agent.name}</h3>
          <div className="agent-meta truncate">{[roleOf(agent), model].filter(Boolean).join(" · ")}</div>
        </div>
        <StatusPill status={PILL[look.status]} label={look.word} />
      </div>
      <div className="agent-task truncate" title={agentTask(agent)}>
        {agentTask(agent) || "No recent action"}
      </div>
      <dl className="agent-stats">
        <div>
          <dt>Runs today</dt>
          <dd>{runs}</dd>
        </div>
        {context && (
          <div>
            <dt>Context</dt>
            <dd>{context} tokens</dd>
          </div>
        )}
        <div>
          <dt>Last action</dt>
          <dd>{timeAgo(agent.last_ts)}</dd>
        </div>
      </dl>
      <div className="agent-actions">
        {agent.task && <TaskButton task={agent.task} />}
        {agent.kind === "team" && (
          <Button
            size="sm"
            aria-label={`${verb} ${agent.name}`}
            title="Paused agents get no new delegation and their tool calls are blocked"
            onClick={() => void run(() => api().post(`${ws(slug)}/agents/${agent.id}/pause`, { paused: !agent.paused }), { failed: `Couldn't ${verb.toLowerCase()} ${agent.name}`, invalidate: keysFor(slug, "agents", "team") })}
          >
            {agent.paused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />} {verb}
          </Button>
        )}
        {agent.kind === "subagent" && agent.status === "working" && (
          <Button size="sm" aria-label={`Stop ${agent.name}`} onClick={() => void stopAgent(agent, slug)}>
            <CircleStop size={13} aria-hidden="true" /> Stop
          </Button>
        )}
        {agent.kind === "manager" && (
          <Button
            size="sm"
            onClick={() => void switchManager(slug, ov.manager_model === "opus" ? "sonnet" : "opus")}
            title={ov.manager_model === "opus" ? "Run the manager on Sonnet as a front desk that hands hard work to Opus" : "Run the manager on Opus at high effort"}
          >
            Use {ov.manager_model === "opus" ? "Sonnet" : "Opus"}
          </Button>
        )}
        <span className="grow" />
        {look.status === "waiting" ? (
          <Button size="sm" variant="primary" onClick={() => setView("review")}>
            Review
          </Button>
        ) : (
          agent.kind === "manager" && (
            <Button size="sm" variant="invert" onClick={() => emit("terminal:focus")} title="Open Claude (Ctrl+`)">
              Open
            </Button>
          )
        )}
      </div>
    </Card>
  );
}

function NewAgentCard() {
  return (
    <Card as="li" variant="outline" className="agent-card agent-new">
      <h3 className="agent-new-title">New agent</h3>
      <p className="agent-meta">Team agents are defined in .hivemind/team.yaml. Ask Claude to add one and it writes the file with you.</p>
      <Button
        variant="primary"
        onClick={() => {
          emit("terminal:send", { text: NEW_AGENT_PROMPT });
          emit("terminal:focus");
        }}
      >
        Ask Claude to add an agent
      </Button>
    </Card>
  );
}

function AgentsOverview({ ov, slug }: { ov: Overview; slug: string }) {
  const [filter, setFilter] = useState<Filter>("all");
  const agents = [...ov.agents.filter((a) => a.kind === "manager"), ...ov.agents.filter((a) => a.kind === "subagent"), ...ov.agents.filter((a) => a.kind === "team")];
  const status = (a: Agent) => agentLook(a).status;
  const count = (f: Filter) => (f === "all" ? agents.length : agents.filter((a) => status(a) === f).length);
  const shown = filter === "all" ? agents : agents.filter((a) => status(a) === filter);
  const hasTeam = ov.agents.some((a) => a.kind === "team");
  return (
    <div className="view-body wide">
      {ov.team_errors.length > 0 && (
        <Card as="div" role="alert" variant="failure" className="team-errors">
          <b>team.yaml has errors</b>
          <ul>
            {ov.team_errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </Card>
      )}
      <div className="view-tabs">
        <SegmentedControl
          label="Filter agents"
          compact
          value={filter}
          onChange={setFilter}
          options={(["all", "working", "waiting", "done"] as const).map((f) => ({ value: f, label: f[0].toUpperCase() + f.slice(1), count: count(f) }))}
        />
      </div>
      {shown.length === 0 && (
        <EmptyState title={agents.length === 0 ? "No agents yet" : "No agents match"} body={agents.length === 0 ? "Ask Claude for something, and every subagent it starts shows up here while it runs." : "Pick another filter to see the rest."} />
      )}
      <ul className="agents-grid" aria-label="Agents">
        {shown.map((a) => (
          <AgentCard key={a.id} agent={a} ov={ov} slug={slug} />
        ))}
        {filter === "all" && <NewAgentCard />}
      </ul>
      {!hasTeam && filter === "all" && (
        <p className="agents-note">The manager uses the built-in helpers (intern, ask, architect) and temporary workers until you add team agents.</p>
      )}
      <p className="agents-note">Tokens and cost per agent are not reported to Hivemind. Context size is shown for the manager only.</p>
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
        <span className="agent-who">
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
  const view = useApp((s) => s.view);
  const setView = useApp((s) => s.setView);
  const tab: Tab = view === "channels" ? "channels" : "agents";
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

  const tabs = (
    <div className="view-tabs">
      <SegmentedControl<Tab>
        label="Agents sections"
        value={tab}
        onChange={(t) => setView(t === "channels" ? "channels" : "team")}
        options={[
          { value: "agents", label: "Agents" },
          { value: "channels", label: "Channels" },
        ]}
      />
    </div>
  );

  if (tab === "channels")
    return (
      <div className="view">
        <PageHeader title="Agents" subtitle="Agent-to-agent messages" />
        {tabs}
        <div className="view-body wide">
          <ChannelsPanel />
        </div>
      </div>
    );

  if (!ov)
    return (
      <div className="view">
        <PageHeader title="Agents" />
        {tabs}
        <div className="view-body">
          {isError ? (
            <Card as="div" role="alert" variant="failure" className="team-error">
              <p>Couldn't load the team. {errorText(error)}</p>
              <Button onClick={() => void refetch()}>Try again</Button>
            </Card>
          ) : (
            <div className="team-loading" aria-busy="true">
              <span className="sr-only">Loading Agents…</span>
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
        title="Agents"
        subtitle={`${ov.agents.length} in this workspace`}
        actions={
          <>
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
            <Button
              size="lg"
              onClick={() => void run(() => api().post(`${ws(slug)}/control/pause`, { paused: !ov.paused }), { failed: ov.paused ? "Couldn't resume the workspace" : "Couldn't pause the workspace", invalidate: keysFor(slug, "overview", "agents") })}
              title="Paused workspaces take no new delegation or tasks"
            >
              {ov.paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />} {ov.paused ? "Resume workspace" : "Pause workspace"}
            </Button>
            <Button size="lg" className="team-stop" onClick={() => void stopRun()} disabled={!ov.agents.some((a) => a.status === "working")}>
              <OctagonX size={14} aria-hidden="true" /> Stop run
            </Button>
          </>
        }
      />
      {tabs}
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
        <div className="team-main">{current ? <ShellPanel key={current.id} slug={slug} shell={current} onRemoved={pickOverview} /> : <AgentsOverview ov={ov} slug={slug} />}</div>
      </SplitView>
      {menu.element}
    </div>
  );
}
