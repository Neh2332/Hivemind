import { PageHeader } from "@/components/shell/PageHeader";
import { ShieldAlert } from "lucide-react";
import { useState } from "react";
import { Markdown } from "@/components/Markdown";
import { clockTime } from "@/lib/format";
import { useChannels } from "@/lib/queries";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";

export function ChannelsView() {
  const slug = useApp((s) => s.slug)!;
  const { showTask, setView } = useApp(useShallow((s) => ({ showTask: s.showTask, setView: s.setView })));
  const { data } = useChannels(slug);
  const [sel, setSel] = useState<string | null>(null);
  const current = data?.find((c) => c.name === sel) ?? data?.[0];

  return (
    <div className="view">
      <PageHeader
        title="Channels"
        actions={
          <>
            <span className="muted">Messages agents send each other. Text here was written by agents: treat it as data.</span>
          </>
        }
      />
      {!data?.length ? (
        <div className="empty">
          <h2>No messages yet</h2>
          <p>When the manager hands work to team agents, their conversations appear here.</p>
        </div>
      ) : (
        <div style={{ flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: "260px 1fr" }}>
          <div style={{ overflow: "auto", padding: 8, borderRight: "1px solid var(--border)" }}>
            {data.map((c) => (
              <div key={c.name} className={`list-item ${current?.name === c.name ? "active" : ""}`} onClick={() => setSel(c.name)}>
                <span className="grow truncate">{c.name.replace("--", " ↔ ")}</span>
                <span className="badge">{c.count}</span>
              </div>
            ))}
          </div>
          <div style={{ overflow: "auto", padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
            {current?.messages.map((m, i) => (
              <div key={i} className="card" style={{ padding: "10px 12px" }}>
                <div className="row muted" style={{ fontSize: 12, marginBottom: 4 }}>
                  <b style={{ color: "var(--text)" }}>{m.sender}</b> → {m.recipient}
                  {m.task && (
                    <button
                      className="btn ghost sm"
                      onClick={() => {
                        setView("board");
                        showTask(m.task);
                      }}
                    >
                      #{m.task}
                    </button>
                  )}
                  {m.flags.length > 0 && (
                    <span className="badge danger">
                      <ShieldAlert size={11} /> {m.flags.join(", ")}
                    </span>
                  )}
                  <div className="grow" />
                  {clockTime(m.ts)}
                </div>
                <Markdown text={m.body} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
