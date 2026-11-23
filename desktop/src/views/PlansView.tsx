import { PageHeader } from "@/components/shell/PageHeader";
import { Copy, ExternalLink, RefreshCw, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Markdown } from "@/components/Markdown";
import { ApiError, api, ws } from "@/lib/api";
import { STATUS_LABEL, STATUS_TONE, timeAgo } from "@/lib/format";
import { queryClient, usePlan, usePlans } from "@/lib/queries";
import { errorText, run, toast } from "@/lib/toast";
import type { PlanRow } from "@/lib/types";
import { useApp } from "@/store";
import { TaskDrawer } from "./TaskDrawer";

const SOURCES: [string, string][] = [
  ["", "All sources"],
  ["task", "Hivemind tasks"],
  ["claude", "Claude Code"],
];

const keyOf = (p: PlanRow) => `${p.source}/${p.name}`;

function copyPath(path: string) {
  const done = () => toast("success", "Copied the path", path, 2500);
  const fail = (e: unknown) => toast("error", "Could not copy the path", errorText(e));
  try {
    const p = navigator.clipboard?.writeText(path);
    if (p) p.then(done, fail);
    else fail(new Error("The clipboard is not available."));
  } catch (e) {
    fail(e);
  }
}

function SourceBadges({ plan }: { plan: PlanRow }) {
  return (
    <>
      <span className="badge">{plan.source === "task" ? "Task" : "Claude Code"}</span>
      {plan.agent && <span className="badge">subagent</span>}
    </>
  );
}

export function PlansView() {
  const slug = useApp((s) => s.slug)!;
  const { openTask, showTask } = useApp(useShallow((s) => ({ openTask: s.openTask, showTask: s.showTask })));
  const [q, setQ] = useState("");
  const [source, setSource] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  const { data, error, isFetching } = usePlans(slug);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (data?.plans ?? []).filter(
      (p) =>
        (!source || p.source === source) &&
        (!needle || [p.title, p.name, p.display_path, p.task?.title ?? ""].some((s) => s.toLowerCase().includes(needle))),
    );
  }, [data, q, source]);
  const current = rows.find((p) => keyOf(p) === sel) ?? rows[0] ?? null;
  const detail = usePlan(slug, current?.source ?? null, current?.name ?? null);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["plans", slug] });
    void queryClient.invalidateQueries({ queryKey: ["plan", slug] });
  };
  const open = (p: PlanRow) => void run(() => api().post(`${ws(slug)}/plans/${p.source}/${encodeURIComponent(p.name)}/open`, {}));

  const empty = data && data.plans.length === 0;
  const folders = data?.claude.folders ?? [];

  return (
    <div className="view">
      <PageHeader
        title="Plans"
        actions={
          <>
            <div className="row" style={{ width: 360, color: "var(--muted)" }}>
              <Search size={13} />
              <input className="input" style={{ height: 28 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search plans and tasks" aria-label="Search plans and tasks" />
            </div>
            <select className="select" style={{ width: 150, height: 28 }} value={source} onChange={(e) => setSource(e.target.value)} aria-label="Plan source">
              {SOURCES.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
            <button className="btn ghost icon sm" onClick={refresh} title="Refresh (the list also refreshes when the window gets focus)" aria-label="Refresh">
              <RefreshCw size={14} />
            </button>
            {isFetching && <div className="spinner" />}
          </>
        }
      />
      <div style={{ flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: "minmax(280px, 380px) 1fr" }}>
        <div style={{ overflow: "auto", padding: 6, borderRight: "1px solid var(--border)", display: "flex", flexDirection: "column" }}>
          {error && !data && <div className="muted pad">{errorText(error)}</div>}
          {data?.truncated && <div className="muted pad">Showing the newest 2,000 plans.</div>}
          {empty && (
            <div className="muted pad">
              <div>No plans yet.</div>
              <div style={{ marginTop: 6 }}>Task plans appear when a planner writes .hivemind/plans/&lt;task&gt;.md. Claude Code plans appear after you use plan mode (Shift+Tab) in this workspace.</div>
            </div>
          )}
          {data && !empty && rows.length === 0 && <div className="muted pad">No plans match.</div>}
          <div className="grow">
            {rows.map((p) => (
              <div key={keyOf(p)} className={`list-item ${current && keyOf(current) === keyOf(p) ? "active" : ""}`} onClick={() => setSel(keyOf(p))} style={{ alignItems: "flex-start" }}>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="row" style={{ gap: 6 }}>
                    <SourceBadges plan={p} />
                    <span className="truncate">{p.title}</span>
                  </div>
                  <div className="muted truncate" style={{ fontSize: 11 }}>
                    <span title={new Date(p.modified * 1000).toLocaleString()}>{timeAgo(p.modified)}</span>
                    {p.task ? ` · task ${p.task.id} · ${STATUS_LABEL[p.task.status]}` : p.task_missing ? " · task removed" : ""}
                  </div>
                </div>
              </div>
            ))}
          </div>
          {data && (
            <div className="muted pad" style={{ fontSize: 11 }}>
              Claude Code plans come from {folders.join(", ")}, matched to this workspace's Claude sessions.
              {data.claude.partial && " Some older sessions are not checked yet; press Refresh."}
            </div>
          )}
        </div>
        <div style={{ overflow: "auto", padding: 16 }}>
          {current ? (
            <>
              <div className="row" style={{ marginBottom: 8, flexWrap: "wrap", gap: 6 }}>
                <b className="grow" style={{ flexBasis: 160 }}>{current.title}</b>
                <SourceBadges plan={current} />
                {current.task && (
                  <>
                    <button className="btn sm" onClick={() => showTask(current.task!.id)} title="Open the task" aria-label={`Task ${current.task.id}: ${current.task.title}`}>
                      Task {current.task.id}: {current.task.title}
                    </button>
                    <span className={`badge ${STATUS_TONE[current.task.status]}`}>{STATUS_LABEL[current.task.status]}</span>
                    {current.task.plan_review && <span className={`badge ${current.task.plan_review === "PASS" ? "success" : "danger"}`}>plan review: {current.task.plan_review}</span>}
                    {current.task.plan_approved && <span className="badge success">plan approved</span>}
                  </>
                )}
                <button className="btn sm" onClick={() => open(current)} title="Open in editor" aria-label="Open in editor">
                  <ExternalLink size={13} /> Open in editor
                </button>
                <button className="btn sm" onClick={() => copyPath(current.path)} title="Copy path" aria-label="Copy path">
                  <Copy size={13} /> Copy path
                </button>
              </div>
              <div className="muted mono selectable" style={{ fontSize: 11, marginBottom: 12 }}>
                {current.display_path}
              </div>
              {detail.error ? (
                detail.error instanceof ApiError && detail.error.status === 404 ? (
                  <div className="empty">This plan is gone. It was deleted or moved.</div>
                ) : (
                  <div className="muted">{errorText(detail.error)}</div>
                )
              ) : detail.data ? (
                <>
                  {detail.data.truncated && <div className="muted" style={{ marginBottom: 8 }}>This plan is over 1 MB. Showing the first 1 MB; open it in your editor for the rest.</div>}
                  <Markdown text={detail.data.markdown} />
                </>
              ) : (
                <div className="spinner" />
              )}
            </>
          ) : (
            <div className="empty">Pick a plan.</div>
          )}
        </div>
      </div>
      {openTask !== null && <TaskDrawer id={openTask} onClose={() => showTask(null)} />}
    </div>
  );
}
