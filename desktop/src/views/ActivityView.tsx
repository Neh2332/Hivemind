import { PageHeader } from "@/components/shell/PageHeader";
import { Pause, Play, Search } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { clockTime } from "@/lib/format";
import { useEvents } from "@/lib/queries";
import type { HiveEvent } from "@/lib/types";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";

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

export function ActivityView() {
  const slug = useApp((s) => s.slug)!;
  const { showTask, setView } = useApp(useShallow((s) => ({ showTask: s.showTask, setView: s.setView })));
  const { data } = useEvents(slug, { limit: 1500 });
  const [agent, setAgent] = useState("");
  const [q, setQ] = useState("");
  const [paused, setPaused] = useState(false);
  const frozen = useRef<HiveEvent[]>([]);
  if (!paused) frozen.current = data ?? [];
  const source = paused ? frozen.current : (data ?? []);

  const agents = useMemo(() => [...new Set((data ?? []).map((e) => e.agent))].sort(), [data]);
  const keyed = useMemo(() => {
    const keys = rowKeys(source);
    return source.map((e, i) => ({ e, key: keys[i] }));
  }, [source]);
  const rows = keyed
    .filter(({ e }) => (!agent || e.agent === agent) && (!q || `${e.agent} ${e.text} ${e.type}`.toLowerCase().includes(q.toLowerCase())))
    .reverse()
    .slice(0, 800);

  return (
    <div className="view">
      <PageHeader
        title="Activity"
        actions={
          <>
            <div className="row" style={{ width: 260, color: "var(--muted)" }}>
              <Search size={13} />
              <input className="input" style={{ height: 28 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter" />
            </div>
            <select className="select" style={{ width: 180, height: 28 }} value={agent} onChange={(e) => setAgent(e.target.value)}>
              <option value="">All agents</option>
              {agents.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
            <div className="grow" />
            <button className="btn" onClick={() => setPaused(!paused)} title="Freeze the feed while you read">
              {paused ? <Play size={14} /> : <Pause size={14} />} {paused ? "Resume feed" : "Pause feed"}
            </button>
          </>
        }
      />
      <div className="view-body">
        {rows.length === 0 ? (
          <div className="empty">
            <h2>No activity yet</h2>
            <p>Hivemind's hooks log every prompt, tool call, file edit and subagent here as it happens.</p>
          </div>
        ) : (
          <table className="table">
            <tbody>
              {rows.map(({ e, key }) => (
                <tr key={key}>
                  <td className="mono muted" style={{ width: 90, fontSize: 12 }}>
                    {clockTime(e.ts)}
                  </td>
                  <td style={{ width: 170 }}>
                    <span className="badge truncate" style={{ maxWidth: 160 }}>
                      {e.agent}
                    </span>
                  </td>
                  <td style={{ width: 120 }}>
                    <span className={`badge ${TYPE_TONE[e.type] ?? ""}`}>{e.type.replace(/_/g, " ")}</span>
                  </td>
                  <td className="selectable" style={{ wordBreak: "break-word" }}>
                    {e.text}
                    {e.via && <span className="muted"> · via {e.via}</span>}
                  </td>
                  <td style={{ width: 70, textAlign: "right" }}>
                    {e.task && (
                      <button
                        className="btn ghost sm"
                        onClick={() => {
                          setView("board");
                          showTask(e.task);
                        }}
                      >
                        #{e.task}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
