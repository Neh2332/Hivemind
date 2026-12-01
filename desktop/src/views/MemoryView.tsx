import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { Search } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Markdown } from "@/components/Markdown";
import { useMemory } from "@/lib/queries";
import { useRoving } from "@/lib/roving";
import { errorText } from "@/lib/toast";
import { useApp } from "@/store";
import "./teamlogs.css";

const TYPES = ["", "feature", "bugfix", "decision", "failed", "plan", "research", "task", "message", "note"];

export function MemoryView({ title = "Memory", tabs }: { title?: string; tabs?: ReactNode }) {
  const slug = useApp((s) => s.slug)!;
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [type, setType] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const { onKeyDown } = useRoving(list, { orientation: "vertical", selector: "button", loop: false });
  useEffect(() => {
    const t = setTimeout(() => setQuery(q), 250);
    return () => clearTimeout(t);
  }, [q]);
  const { data: fresh, isError, error, refetch } = useMemory(slug, query, type || undefined);
  const last = useRef(fresh);
  if (fresh) last.current = fresh;
  const data = fresh ?? last.current;
  const current = data?.find((e) => e.id === sel) ?? data?.[0];
  const count = data?.length ?? 0;

  const clear = () => {
    setQ("");
    setQuery("");
    setType("");
  };

  const body = () => {
    if (isError)
      return (
        <div role="alert">
          <EmptyState title="Couldn't load memory" body={errorText(error)} action={{ label: "Try again", onClick: () => void refetch() }} />
        </div>
      );
    if (!data)
      return (
        <div aria-busy="true">
          <span className="sr-only">Loading memory…</span>
        </div>
      );
    if (data.length === 0)
      return query || type ? (
        <EmptyState title="No matches" body="Nothing in memory matches that search." action={{ label: "Clear search", onClick: clear }} />
      ) : (
        <EmptyState title="Nothing remembered yet" body="Task logs, plans and decisions are indexed here as the team works." />
      );
    return (
      <div className="tl-split">
        <section aria-label="Results" className="tl-side is-wide">
          <ul ref={list} onKeyDown={onKeyDown} className="tl-list">
            {data.map((e) => (
              <li key={e.id} className={`list-item tl-item ${current?.id === e.id ? "active" : ""}`}>
                <button type="button" className="tl-row is-top" aria-current={current?.id === e.id ? "true" : undefined} onClick={() => setSel(e.id)}>
                  <span className="badge">{e.type}</span>
                  <span className="grow">
                    <span className="truncate tl-block">
                      {e.title}
                    </span>
                    <span className="muted truncate tl-block tl-caption">
                      {e.date} {e.task ? `· task ${e.task}` : ""} · {e.path}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
        {current && (
          <article className="tl-main">
            <div className="row tl-detail-head">
              <h2 className="grow tl-detail-title">
                {current.title}
              </h2>
              {current.trust !== "trusted" && <span className="badge warning">{current.trust}</span>}
              <span className="muted mono tl-caption">
                {current.id}
              </span>
            </div>
            <Markdown text={current.body} />
          </article>
        )}
      </div>
    );
  };

  return (
    <div className="view">
      <PageHeader
        title={title}
        actions={
          <>
            <div className="row tl-search is-wide">
              <Search size={13} aria-hidden="true" />
              <input
                type="search"
                className="input"
                aria-label="Search memory"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search decisions, plans, research, task logs"
              />
            </div>
            <select className="select tl-select is-narrow" aria-label="Type" value={type} onChange={(e) => setType(e.target.value)}>
              {TYPES.map((t) => (
                <option key={t} value={t}>
                  {t || "All types"}
                </option>
              ))}
            </select>
            <span role="status" className="muted">
              {data && !isError ? `${count} ${count === 1 ? "entry" : "entries"}` : ""}
            </span>
          </>
        }
      />
      {tabs}
      <div className="view-body wide">{body()}</div>
    </div>
  );
}
