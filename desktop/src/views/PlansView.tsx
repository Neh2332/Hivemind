import { PageHeader } from "@/components/shell/PageHeader";
import { Copy, ExternalLink, FileText, RefreshCw, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { EmptyState } from "@/components/EmptyState";
import { Markdown } from "@/components/Markdown";
import { Meter } from "@/components/Meter";
import { Status } from "@/components/Status";
import { ApiError, api, ws } from "@/lib/api";
import { emit } from "@/lib/bus";
import { useDialogs } from "@/lib/dialogs";
import { STATUS_LABEL, timeAgo } from "@/lib/format";
import { queryClient, usePlan, usePlans } from "@/lib/queries";
import { useRoving } from "@/lib/roving";
import { errorText, run, toast } from "@/lib/toast";
import type { PlanRow } from "@/lib/types";
import { useApp } from "@/store";
import { Button, Card, PlanStep } from "@/ui";
import { planSteps, splitPlan } from "./planDoc";
import { TaskDrawer } from "./TaskDrawer";
import "./PlansView.css";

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

function PlanDocument({ markdown }: { markdown: string }) {
  const segments = useMemo(() => splitPlan(markdown), [markdown]);
  const steps = planSteps(segments);
  const done = steps.filter((s) => s.done).length;
  return (
    <>
      {steps.length > 0 && (
        <div className="plans-progress">
          <span className="plans-pct" aria-hidden="true">
            {Math.round((done / steps.length) * 100)}%
          </span>
          <Meter value={done} max={steps.length} label="Plan progress" text={`${done} of ${steps.length} steps done`} />
        </div>
      )}
      {segments.map((s, i) =>
        s.kind === "md" ? (
          <Markdown key={i} text={s.text} className="prose" />
        ) : (
          <ul key={i} className="plans-steps" aria-label="Plan steps">
            {s.steps.map((step, j) => (
              <li key={j}>
                <PlanStep readOnly text={step.text} state={step.done ? "done" : "todo"} />
              </li>
            ))}
          </ul>
        ),
      )}
    </>
  );
}

export function PlansView() {
  const slug = useApp((s) => s.slug)!;
  const { openTask, showTask } = useApp(useShallow((s) => ({ openTask: s.openTask, showTask: s.showTask })));
  const openNamed = useDialogs((s) => s.openNamed);
  const [q, setQ] = useState("");
  const [source, setSource] = useState("");
  const [sel, setSel] = useState<string | null>(() => useApp.getState().openPlan);
  useEffect(() => {
    useApp.getState().showPlan(null);
  }, []);
  const { data, error, isFetching, isLoading, refetch } = usePlans(slug);
  const list = useRef<HTMLUListElement>(null);
  const { onKeyDown } = useRoving(list, { orientation: "vertical", selector: ".list-item", loop: false });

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
  const open = (p: PlanRow) => void run(() => api().post(`${ws(slug)}/plans/${p.source}/${encodeURIComponent(p.name)}/open`, {}), { failed: "Couldn't open the plan" });
  const discuss = (p: PlanRow) => {
    emit("terminal:send", { text: `Let's talk about the plan in ${p.display_path}. ` });
    emit("terminal:focus");
  };

  const empty = data && data.plans.length === 0;
  const folders = data?.claude.folders ?? [];
  const foldersNote = `Claude Code plans come from ${folders.join(", ")}, matched to this workspace's Claude sessions.${data?.claude.partial ? " Some older sessions are not checked yet; press Refresh." : ""}`;
  const count = data?.plans.length ?? 0;

  return (
    <div className="view">
      <PageHeader
        title="Plans"
        subtitle={data ? `${count} ${count === 1 ? "plan" : "plans"} in this workspace` : undefined}
        actions={
          <>
            <div className="row plans-search">
              <Search size={13} aria-hidden="true" />
              <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search plans and tasks" aria-label="Search plans and tasks" />
            </div>
            <select className="select plans-source" value={source} onChange={(e) => setSource(e.target.value)} aria-label="Plan source">
              {SOURCES.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
            <button className="btn ghost icon sm" onClick={refresh} title="Refresh (the list also refreshes when the window gets focus)" aria-label="Refresh">
              <RefreshCw size={14} aria-hidden="true" />
            </button>
            {isFetching && <div className="spinner" aria-hidden="true" />}
          </>
        }
      />
      {isLoading && (
        <div className="plans-state" aria-busy="true">
          <span className="sr-only">Loading Plans…</span>
          <div className="spinner" aria-hidden="true" />
        </div>
      )}
      {error && !data && (
        <div className="plans-state" role="alert">
          <h2>Couldn't load the plans</h2>
          <p className="selectable">{errorText(error)}</p>
          <Button onClick={() => void refetch()}>Try again</Button>
        </div>
      )}
      {empty && (
        <EmptyState
          icon={<FileText size={22} />}
          title="No plans yet"
          body={`Task plans appear when a planner writes .hivemind/plans/<task>.md. Claude Code plans appear after you use plan mode (Shift+Tab) in this workspace. ${foldersNote}`}
          action={{ label: "New task…", keys: "Ctrl+Shift+N", onClick: () => openNamed("new-task") }}
        />
      )}
      {data && !empty && (
        <div className="plans-split">
          <section className="plans-list" aria-labelledby="plans-list-title">
            <h2 id="plans-list-title" className="sr-only">
              Plans
            </h2>
            {data.truncated && <p className="muted plans-note">Showing the newest 2,000 plans.</p>}
            {rows.length === 0 && <p className="muted plans-note">No plans match.</p>}
            <ul ref={list} className="plans-rows" aria-labelledby="plans-list-title" onKeyDown={onKeyDown}>
              {rows.map((p) => {
                const on = current !== null && keyOf(current) === keyOf(p);
                return (
                  <li key={keyOf(p)}>
                    <button type="button" className={`list-item plans-card ${on ? "active" : ""}`} aria-current={on ? "true" : undefined} onClick={() => setSel(keyOf(p))}>
                      <span className="row plans-row-title">
                        <SourceBadges plan={p} />
                        <span className="truncate">{p.title}</span>
                      </span>
                      <span className="muted truncate plans-meta">
                        <span title={new Date(p.modified * 1000).toLocaleString()}>{timeAgo(p.modified)}</span>
                        {p.task ? ` · task ${p.task.id} · ${STATUS_LABEL[p.task.status]}` : p.task_missing ? " · task removed" : ""}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <p className="muted plans-note">{foldersNote}</p>
          </section>
          <Card as="section" className="plans-detail" aria-labelledby={current ? "plans-detail-title" : undefined}>
            {current ? (
              <>
                <p className="muted mono selectable plans-path">{current.display_path}</p>
                <h2 id="plans-detail-title" className="plans-title">
                  {current.title}
                </h2>
                <div className="row plans-detail-head">
                  <SourceBadges plan={current} />
                  {current.task && (
                    <>
                      <Button size="sm" onClick={() => showTask(current.task!.id)} title="Open the task" aria-label={`Task ${current.task.id}: ${current.task.title}`}>
                        Task {current.task.id}: {current.task.title}
                      </Button>
                      <Status status={current.task.status} kind="task" />
                      {current.task.plan_review && <span className={`badge ${current.task.plan_review === "PASS" ? "success" : "danger"}`}>plan review: {current.task.plan_review}</span>}
                      {current.task.plan_approved && <span className="badge success">plan approved</span>}
                    </>
                  )}
                  <span className="muted plans-when">Updated {timeAgo(current.modified)}</span>
                </div>
                {detail.error ? (
                  detail.error instanceof ApiError && detail.error.status === 404 ? (
                    <p className="muted">This plan is gone. It was deleted or moved.</p>
                  ) : (
                    <div role="alert">
                      <p className="muted">{errorText(detail.error)}</p>
                      <Button onClick={() => void detail.refetch()}>Try again</Button>
                    </div>
                  )
                ) : detail.data ? (
                  <>
                    {detail.data.truncated && <p className="muted">This plan is over 1 MB. Showing the first 1 MB; open it in your editor for the rest.</p>}
                    <PlanDocument markdown={detail.data.markdown} />
                  </>
                ) : (
                  <div aria-busy="true">
                    <span className="sr-only">Loading the plan…</span>
                    <div className="spinner" aria-hidden="true" />
                  </div>
                )}
                <div className="plans-footer">
                  <Button variant="invert" onClick={() => discuss(current)}>
                    Discuss with Manager
                  </Button>
                  <Button onClick={() => open(current)} title="Open in editor" aria-label="Open in editor">
                    <ExternalLink size={13} aria-hidden="true" /> Open in editor
                  </Button>
                  <Button onClick={() => copyPath(current.path)} title="Copy path" aria-label="Copy path">
                    <Copy size={13} aria-hidden="true" /> Copy path
                  </Button>
                </div>
              </>
            ) : (
              <p className="muted">Pick a plan.</p>
            )}
          </Card>
        </div>
      )}
      {openTask !== null && <TaskDrawer id={openTask} onClose={() => showTask(null)} />}
    </div>
  );
}
