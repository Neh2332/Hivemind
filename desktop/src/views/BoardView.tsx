import { PageHeader } from "@/components/shell/PageHeader";
import { CircleAlert, GitBranch, Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { api, ws } from "@/lib/api";
import { confirm, useDialogs } from "@/lib/dialogs";
import { COLUMN_STATUS, STATUS_LABEL, STATUS_TONE } from "@/lib/format";
import { taskKeys, useAgents, useTasks } from "@/lib/queries";
import { run } from "@/lib/toast";
import type { TaskSummary } from "@/lib/types";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { TaskDrawer } from "./TaskDrawer";
import "./BoardView.css";

function TaskCard({ t, working, onOpen }: { t: TaskSummary; working: string[]; onOpen: () => void }) {
  return (
    <div
      className={`task-card card ${t.needs_you.length ? "needs" : ""}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData("text/hivemind-task", String(t.id));
        e.dataTransfer.effectAllowed = "move";
      }}
      onClick={onOpen}
      onKeyDown={(e) => e.key === "Enter" && onOpen()}
      tabIndex={0}
      role="button"
    >
      <div className="row" style={{ gap: 6 }}>
        <span className="task-id mono">#{t.id}</span>
        <span className={`badge ${STATUS_TONE[t.status]}`}>{STATUS_LABEL[t.status]}</span>
        {t.kind === "quick" && <span className="badge">quick</span>}
        <div className="grow" />
        {t.verdict && <span className={`badge ${t.verdict === "PASS" ? "success" : "danger"}`}>{t.verdict}</span>}
      </div>
      <div className="task-title">{t.title}</div>
      <div className="row task-meta">
        {t.assignee && <span className="muted">@{t.assignee}</span>}
        {t.branch && (
          <span className="muted row" style={{ gap: 3 }}>
            <GitBranch size={11} />
            <span className="truncate" style={{ maxWidth: 120 }}>
              {t.branch.replace(/^hivemind\//, "")}
            </span>
          </span>
        )}
        <div className="grow" />
        {working.length > 0 && <span className="status-dot busy" title={`${working.join(", ")} working on it`} />}
      </div>
      {t.needs_you.length > 0 && (
        <div className="task-needs">
          <CircleAlert size={12} /> <span className="truncate">{t.needs_you[t.needs_you.length - 1].replace(/.*! needs you:?\s*/i, "")}</span>
        </div>
      )}
    </div>
  );
}

export function BoardView() {
  const slug = useApp((s) => s.slug)!;
  const { openTask, showTask } = useApp(useShallow((s) => ({ openTask: s.openTask, showTask: s.showTask })));
  const openNamed = useDialogs((s) => s.openNamed);
  const { data, isLoading } = useTasks(slug);
  const { data: agents } = useAgents(slug);
  const [filter, setFilter] = useState("");
  const [over, setOver] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(true);

  const workingOn = useMemo(() => {
    const m = new Map<number, string[]>();
    for (const a of agents ?? []) if (a.task && a.status === "working") m.set(a.task, [...(m.get(a.task) ?? []), a.name]);
    return m;
  }, [agents]);

  const tasks = (data?.tasks ?? []).filter((t) => {
    const q = filter.trim().toLowerCase();
    return !q || `#${t.id} ${t.title} ${t.assignee} ${t.branch}`.toLowerCase().includes(q);
  });

  const move = async (id: number, column: string) => {
    const status = COLUMN_STATUS[column];
    const task = data?.tasks.find((t) => t.id === id);
    if (!task || !status) return;
    const col = data?.columns.find((c) => c.title === column);
    if (col?.statuses.includes(task.status)) return;
    if (status === "done" || status === "needs_approval") {
      const ok = await confirm({ title: `Move task #${id} to ${column}?`, confirmLabel: `Move to ${column}` });
      if (!ok) return;
    }
    await run(() => api().post(`${ws(slug)}/tasks/${id}/move`, { status }), { invalidate: taskKeys(slug) });
  };

  return (
    <div className="view board-view">
      <PageHeader
        title="Board"
        actions={
          <>
            <div className="row board-filter">
              <Search size={13} />
              <input className="input" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter tasks" />
            </div>
            <label className="row muted" style={{ cursor: "pointer" }}>
              <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Done column
            </label>
            <div className="grow" />
            <button className="btn primary" onClick={() => openNamed("new-task")}>
              <Plus size={14} /> New task
            </button>
          </>
        }
      />
      {data?.errors.length ? <div className="board-errors">Skipped task files with errors: {data.errors.join("; ")}</div> : null}
      <div className="board-body">
        {isLoading && <div className="spinner" />}
        <div className="board">
          {data?.columns
            .filter((c) => showDone || c.title !== "Done")
            .map((c) => {
              const rows = tasks.filter((t) => c.statuses.includes(t.status)).sort((a, b) => b.id - a.id);
              return (
                <section
                  key={c.title}
                  className={`board-col ${over === c.title ? "over" : ""}`}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes("text/hivemind-task")) {
                      e.preventDefault();
                      setOver(c.title);
                    }
                  }}
                  onDragLeave={() => setOver(null)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setOver(null);
                    const id = Number(e.dataTransfer.getData("text/hivemind-task"));
                    if (id) void move(id, c.title);
                  }}
                >
                  <header>
                    <span>{c.title}</span>
                    <span className="badge">{rows.length}</span>
                  </header>
                  <div className="board-cards">
                    {rows.map((t) => (
                      <TaskCard key={t.id} t={t} working={workingOn.get(t.id) ?? []} onOpen={() => showTask(t.id)} />
                    ))}
                    {rows.length === 0 && <div className="board-empty">Drop a task here</div>}
                  </div>
                </section>
              );
            })}
        </div>
        {!isLoading && data && data.tasks.length === 0 && (
          <div className="empty">
            <h2>No tasks yet</h2>
            <p>Ask Claude for something bigger than a quick question and the manager files a task, or create one yourself.</p>
            <button className="btn primary" onClick={() => openNamed("new-task")}>
              <Plus size={14} /> New task
            </button>
          </div>
        )}
      </div>
      {openTask !== null && <TaskDrawer id={openTask} onClose={() => showTask(null)} />}
    </div>
  );
}
