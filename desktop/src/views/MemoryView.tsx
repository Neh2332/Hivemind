import { PageHeader } from "@/components/shell/PageHeader";
import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Markdown } from "@/components/Markdown";
import { useMemory } from "@/lib/queries";
import { useApp } from "@/store";

const TYPES = ["", "feature", "bugfix", "decision", "failed", "plan", "research", "task", "message", "note"];

export function MemoryView() {
  const slug = useApp((s) => s.slug)!;
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [type, setType] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setQuery(q), 250);
    return () => clearTimeout(t);
  }, [q]);
  const { data, isFetching } = useMemory(slug, query, type || undefined);
  const current = data?.find((e) => e.id === sel) ?? data?.[0];

  return (
    <div className="view">
      <PageHeader
        title="Memory"
        actions={
          <>
            <div className="row" style={{ width: 360, color: "var(--muted)" }}>
              <Search size={13} />
              <input className="input" style={{ height: 28 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search decisions, plans, research, task logs" />
            </div>
            <select className="select" style={{ width: 150, height: 28 }} value={type} onChange={(e) => setType(e.target.value)}>
              {TYPES.map((t) => (
                <option key={t} value={t}>
                  {t || "All types"}
                </option>
              ))}
            </select>
            {isFetching && <div className="spinner" />}
          </>
        }
      />
      <div style={{ flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: "minmax(280px, 380px) 1fr" }}>
        <div style={{ overflow: "auto", padding: 6, borderRight: "1px solid var(--border)" }}>
          {data?.length === 0 && <div className="muted pad">{query ? "No matches." : "Nothing remembered yet. Task logs, plans and decisions are indexed as the team works."}</div>}
          {data?.map((e) => (
            <div key={e.id} className={`list-item ${current?.id === e.id ? "active" : ""}`} onClick={() => setSel(e.id)} style={{ alignItems: "flex-start" }}>
              <span className="badge" style={{ marginTop: 1 }}>
                {e.type}
              </span>
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="truncate">{e.title}</div>
                <div className="muted truncate" style={{ fontSize: 11 }}>
                  {e.date} {e.task ? `· task ${e.task}` : ""} · {e.path}
                </div>
              </div>
            </div>
          ))}
        </div>
        <div style={{ overflow: "auto", padding: 16 }}>
          {current ? (
            <>
              <div className="row" style={{ marginBottom: 8 }}>
                <b className="grow">{current.title}</b>
                {current.trust !== "trusted" && <span className="badge warning">{current.trust}</span>}
                <span className="muted mono" style={{ fontSize: 11 }}>
                  {current.id}
                </span>
              </div>
              <Markdown text={current.body} />
            </>
          ) : (
            <div className="empty">Pick an entry.</div>
          )}
        </div>
      </div>
    </div>
  );
}
