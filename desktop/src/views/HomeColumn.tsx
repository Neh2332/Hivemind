import { decide } from "@/components/ApprovalWatcher";
import { emit } from "@/lib/bus";
import { useOverview, useApprovals, useTasks } from "@/lib/queries";
import { usePulls } from "@/lib/scm";
import type { Agent, Approval } from "@/lib/types";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { AgentRow, ApprovalCard, Button, Card, StatTile } from "@/ui";
import { agentLook, agentTask } from "./team/agentLook";
import "./HomeColumn.css";

const isCommand = (a: Approval) => a.tool === "Bash" || a.tool === "PowerShell";

const ask = (a: Approval) => `${a.agent ?? "manager"} would like to ${isCommand(a) ? "run a command" : `use ${a.tool}`}`;

function Approvals({ slug }: { slug: string }) {
  const { data } = useApprovals(slug);
  if (!data?.length) return null;
  return (
    <section className="home-col-approvals" aria-label="Waiting for approval">
      {data.map((a) => (
        <ApprovalCard key={a.id} title={ask(a)} command={a.detail} onApprove={() => void decide(slug, a, "approve")} onSecondary={() => void decide(slug, a, "reject")} />
      ))}
    </section>
  );
}

function Agents({ slug }: { slug: string }) {
  const { data: ov } = useOverview(slug);
  const { setView, showTask } = useApp(useShallow((s) => ({ setView: s.setView, showTask: s.showTask })));
  const agents = (ov?.agents ?? []).slice(0, 6);

  const open = (a: Agent) => {
    if (a.kind === "manager") emit("terminal:focus");
    else if (a.task) {
      setView("board");
      showTask(a.task);
    } else setView("team");
  };

  return (
    <Card as="section" aria-labelledby="home-col-agents" className="home-col-card">
      <div className="home-col-head">
        <h2 id="home-col-agents">Agents</h2>
        <Button size="sm" onClick={() => setView("team")}>
          All agents
        </Button>
      </div>
      {agents.length === 0 ? (
        <p className="home-col-empty">{ov ? "No agents are running. Ask Claude for something and its subagents show up here." : "Loading agents…"}</p>
      ) : (
        <ul className="home-col-agents" aria-label="Agents">
          {agents.map((a) => {
            const look = agentLook(a);
            return (
              <li key={a.id}>
                <AgentRow name={a.name} task={agentTask(a)} status={look.status} label={look.word} onSelect={() => open(a)} />
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function PlanTile({ slug }: { slug: string }) {
  const setView = useApp((s) => s.setView);
  const { data } = useTasks(slug);
  const total = data?.tasks.length ?? 0;
  const done = data?.tasks.filter((t) => t.status === "done").length ?? 0;
  return (
    <StatTile
      label="Plan"
      value={total ? `${done} of ${total}` : "None yet"}
      caption={total ? "tasks done" : data ? "No tasks in this workspace yet." : "Loading tasks…"}
      progress={total ? { value: done, max: total, label: "Tasks done" } : undefined}
      onOpen={() => setView("plans")}
    />
  );
}

function PullTile({ slug }: { slug: string }) {
  const setView = useApp((s) => s.setView);
  const { data } = usePulls(slug, "open");
  const count = data?.pulls.length ?? 0;
  const note = data?.error ? "GitHub isn't set up for this workspace." : data ? "open for this repository" : "Loading pull requests…";
  return <StatTile label="Pull requests" value={data && !data.error ? count : "—"} caption={note} onOpen={() => setView("github")} />;
}

export function HomeColumn() {
  const slug = useApp((s) => s.slug);
  if (!slug) return null;
  return (
    <section className="home-col" aria-label="Workspace status">
      <Approvals slug={slug} />
      <Agents slug={slug} />
      <div className="home-col-tiles">
        <PlanTile slug={slug} />
        <PullTile slug={slug} />
      </div>
    </section>
  );
}
