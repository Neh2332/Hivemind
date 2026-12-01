import { Play, Search } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { emit } from "@/lib/bus";
import { timeAgo } from "@/lib/format";
import { chatMatches, shortTokens, useChats } from "@/terminal/ChatsDialog";
import { useApp } from "@/store";
import { Button, Card, SegmentedControl, StatusPill } from "@/ui";
import { ActivityView } from "./ActivityView";
import { EmptyCard } from "./EmptyCard";
import "./pages.css";

type Tab = "chats" | "activity";

function Chats({ slug }: { slug: string }) {
  const [q, setQ] = useState("");
  const { data, isLoading } = useChats(slug);
  const active = data?.last ?? null;
  const rows = (data?.chats ?? []).filter((c) => chatMatches(c, q));
  return (
    <div className="view-body wide pg-stack">
      <div className="row">
        <Search size={13} aria-hidden="true" />
        <input className="input grow" type="search" aria-label="Search past chats" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by title, first message or task number" />
      </div>
      <section aria-labelledby="history-chats">
        <h2 id="history-chats" className="pg-section">
          Past chats
        </h2>
        {isLoading ? (
          <div aria-busy="true">
            <span className="sr-only">Loading past chats…</span>
          </div>
        ) : rows.length === 0 ? (
          <EmptyCard title={q ? "No chats match" : "No saved chats yet"} body={q ? "Nothing matches the search." : "Claude Code saves every chat. Your first conversation here will show up in this list."} />
        ) : (
          <ul className="pg-rows" aria-label="Past chats">
            {rows.map((c) => {
              const title = c.title || c.first_prompt || "(no message)";
              return (
                <Card as="li" small key={c.id} variant={c.id === active ? "selected" : "default"} className="pg-row">
                  <div className="pg-row-text">
                    <span className="pg-row-title truncate">{title}</span>
                    <span className="pg-meta">
                      started {c.started ? new Date(c.started).toLocaleString() : "?"} · last active {timeAgo(c.updated)} · {shortTokens(c.total_tokens)} tokens
                      {c.tasks.length > 0 && ` · tasks ${c.tasks.map((t) => `#${t}`).join(", ")}`}
                    </span>
                  </div>
                  {c.id === active ? (
                    <StatusPill status={data?.running ? "live" : "done"} label={data?.running ? "Open now" : "Last chat"} />
                  ) : (
                    <Button size="sm" variant="primary" aria-label={`Resume ${title}`} onClick={() => emit("terminal:resume", { sessionId: c.id })}>
                      <Play size={12} aria-hidden="true" /> Resume
                    </Button>
                  )}
                </Card>
              );
            })}
          </ul>
        )}
      </section>
      <EmptyCard title="Checkpoints" body="Checkpoints and rewind aren't available yet. Hivemind doesn't record them." />
    </div>
  );
}

export function HistoryView() {
  const slug = useApp((s) => s.slug)!;
  const view = useApp((s) => s.view);
  const setView = useApp((s) => s.setView);
  const tab: Tab = view === "activity" ? "activity" : "chats";
  const tabs = (
    <div className="view-tabs">
      <SegmentedControl<Tab>
        label="History sections"
        compact
        value={tab}
        onChange={(t) => setView(t === "activity" ? "activity" : "history")}
        options={[
          { value: "chats", label: "Chats" },
          { value: "activity", label: "Activity" },
        ]}
      />
    </div>
  );
  if (tab === "activity") return <ActivityView title="History" tabs={tabs} />;
  return (
    <div className="view">
      <PageHeader title="History" />
      {tabs}
      <Chats slug={slug} />
    </div>
  );
}
