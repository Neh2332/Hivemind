import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { Pause, Play, Search } from "lucide-react";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { clockTime } from "@/lib/format";
import { useEvents } from "@/lib/queries";
import { useRoving } from "@/lib/roving";
import { errorText } from "@/lib/toast";
import type { HiveEvent } from "@/lib/types";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import "./teamlogs.css";

const TYPE_TONE: Record<string, string> = {
  prompt: "accent",
  stop: "",
  tool_use: "",
  file_edit: "info",
  subagent_start: "accent",
  subagent_stop: "success",
  blocked: "danger",
  user_stop: "danger",
  approved: "success",
  status: "info",
  message: "",
  route: "",
  attention: "warning",
};

export function rowKeys(events: HiveEvent[]): string[] {
  const seen = new Map<string, number>();
  return events.map((e) => {
    const base = `${e.ts}|${e.agent}|${e.type}|${e.text}|${e.tool ?? ""}|${e.task ?? ""}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return `${base}#${n}`;
  });
}

export function ActivityView({ title = "Activity", tabs }: { title?: string; tabs?: ReactNode }) {
  const slug = useApp((s) => s.slug)!;
  const { showTask, setView } = useApp(useShallow((s) => ({ showTask: s.showTask, setView: s.setView })));
  const { data, isError, error, refetch } = useEvents(slug, { limit: 1500 });
  const [agent, setAgent] = useState("");
  const [q, setQ] = useState("");
  const [paused, setPaused] = useState(false);
  const frozen = useRef<HiveEvent[]>([]);
  const list = useRef<HTMLUListElement>(null);
  const { onKeyDown } = useRoving(list, { orientation: "vertical", selector: "button", loop: false });
  if (!paused) frozen.current = data ?? [];
  const source = paused ? frozen.current : (data ?? []);

  const agents = useMemo(() => [...new Set((data ?? []).map((e) => e.agent))].sort(), [data]);
  const keyed = useMemo(() => {
    const keys = rowKeys(source);
    return source.map((e, i) => ({ e, key: keys[i] }));
  }, [source]);
  const held = useMemo(() => {
    if (!paused) return 0;
    const shown = new Set(keyed.map((k) => k.key));
    return rowKeys(data ?? []).filter((k) => !shown.has(k)).length;
  }, [paused, keyed, data]);
  const rows = keyed
    .filter(({ e }) => (!agent || e.agent === agent) && (!q || `${e.agent} ${e.text} ${e.type}`.toLowerCase().includes(q.toLowerCase())))
    .reverse()
    .slice(0, 800);

  const body = () => {
    if (isError && !data)
      return (
        <div role="alert">
          <EmptyState title="Couldn't load activity" body={errorText(error)} action={{ label: "Try again", onClick: () => void refetch() }} />
        </div>
      );
    if (!data)
      return (
        <div aria-busy="true">
          <span className="sr-only">Loading activity…</span>
        </div>
      );
    if (source.length === 0)
      return <EmptyState title="No activity yet" body="Hivemind's hooks log every prompt, tool call, file edit and subagent here as it happens." />;
    if (rows.length === 0)
      return (
        <EmptyState
          title="No matching events"
          body="No event matches the filter or agent you picked."
          action={{
            label: "Clear filters",
            onClick: () => {
              setQ("");
              setAgent("");
            },
          }}
        />
      );
    return (
      <ul ref={list} onKeyDown={onKeyDown} aria-label="Events, newest first" className="tl-list">
        {rows.map(({ e, key }) => (
          <li key={key} className="row tl-event tl-line">
            <time className="mono muted tl-caption tl-time" dateTime={e.ts}>
              {clockTime(e.ts)}
            </time>
            <span className="badge truncate tl-agent">
              {e.agent}
            </span>
            <span className={`badge ${TYPE_TONE[e.type] ?? ""}`}>{e.type.replace(/_/g, " ")}</span>
            <span className="selectable grow tl-break tl-text">
              {e.text}
              {e.via && <span className="muted"> · via {e.via}</span>}
            </span>
            {e.task && (
              <button
                type="button"
                className="btn ghost sm"
                title={`Open task ${e.task} on the board`}
                onClick={() => {
                  setView("board");
                  showTask(e.task);
                }}
              >
                Task {e.task}
              </button>
            )}
          </li>
        ))}
      </ul>
    );
  };

  return (
    <div className="view">
      <PageHeader
        title={title}
        actions={
          <>
            <div role="group" aria-label="Filter activity" className="row tl-wrap">
              <div className="row tl-search">
                <Search size={13} aria-hidden="true" />
                <input className="input" aria-label="Filter events" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter" />
              </div>
              <select className="select tl-select" aria-label="Agent" value={agent} onChange={(e) => setAgent(e.target.value)}>
                <option value="">All agents</option>
                {agents.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </div>
            <div className="grow" />
            <span role="status" className="muted">
              {paused && held > 0 ? `${held} new ${held === 1 ? "event" : "events"}` : ""}
            </span>
            <button type="button" className="btn" aria-pressed={paused} onClick={() => setPaused(!paused)} title={paused ? "Show new events again" : "Hold new events while you read"}>
              {paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />} {paused ? "Resume updates" : "Pause updates"}
            </button>
          </>
        }
      />
      {tabs}
      <div className="view-body">{body()}</div>
    </div>
  );
}
