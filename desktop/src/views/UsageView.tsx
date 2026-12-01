import { PageHeader } from "@/components/shell/PageHeader";
import { useOverview } from "@/lib/queries";
import { useApp } from "@/store";
import { StatTile } from "@/ui";
import { EmptyCard } from "./EmptyCard";
import "./pages.css";

export function UsageView() {
  const slug = useApp((s) => s.slug)!;
  const { data: ov } = useOverview(slug);
  const runs = (ov?.agents ?? []).reduce((n, a) => n + Object.values(a.runs_today).reduce((m, v) => m + v, 0), 0);
  const working = (ov?.agents ?? []).filter((a) => a.status === "working").length;
  const context = ov?.context_tokens ?? null;
  return (
    <div className="view">
      <PageHeader title="Usage" subtitle="Today's numbers for this workspace" />
      <div className="view-body wide pg-stack">
        <div className="pg-tiles">
          <StatTile label="Manager model" value={ov?.manager_model ?? "…"} caption="from the team overview" />
          <StatTile label="Manager context" value={context !== null ? `${Math.round(context / 1000)}k` : "—"} caption={context !== null ? "tokens in the manager's session" : "The manager has no session yet."} />
          <StatTile label="Runs today" value={ov ? runs : "…"} caption="across every agent" />
          <StatTile label="Working now" value={ov ? working : "…"} caption="agents with a run in progress" />
        </div>
        <div className="pg-grid pg-grid-3">
          <EmptyCard title="Daily limits" body="The desktop doesn't read the daily token caps. They are set with hm caps in a terminal." />
          <EmptyCard title="Daily history" body="Spend per day isn't reported to Hivemind yet." />
          <EmptyCard title="By agent and by model" body="Tokens and cost per agent and per model aren't reported to Hivemind yet." />
        </div>
      </div>
    </div>
  );
}
