import { PageHeader } from "@/components/shell/PageHeader";
import { ArrowRightLeft, CircleAlert, GitBranch, Plus, Search, Wrench } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { Menu } from "@/components/Menu";
import { Status } from "@/components/Status";
import { api, ws } from "@/lib/api";
import { confirm, useDialogs } from "@/lib/dialogs";
import { COLUMN_STATUS } from "@/lib/format";
import { taskKeys, useAgents, useTasks } from "@/lib/queries";
import { useRoving } from "@/lib/roving";
import { errorText, run } from "@/lib/toast";
import type { TaskSummary } from "@/lib/types";
import { useApp } from "@/store";
import { Button, Card, SegmentedControl } from "@/ui";
import { useShallow } from "zustand/react/shallow";
import { BuildPanel } from "./BuildView";
import { TaskDrawer } from "./TaskDrawer";
import "./BoardView.css";

const plural = (n: number) => `${n === 1 ? "task" : "tasks"}`;

function TaskCard({ t, working, columns, onOpen, onMove }: { t: TaskSummary; working: string[]; columns: string[]; onOpen: () => void; onMove: (column: string) => void }) {
  return (
    <Card
      as="li"
      small
      variant={t.needs_you.length ? "attention" : "default"}
      className="task-card"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData("text/hivemind-task", String(t.id));
        e.dataTransfer.effectAllowed = "move";
      }}
    >
      <button type="button" className="task-open" data-task={t.id} onClick={onOpen}>
        <span className="task-row">
          <span className="task-id mono">#{t.id}</span> <Status status={t.status} kind="task" />
          {t.kind === "quick" && <span className="badge">quick</span>}
          {t.verdict && (
            <span className={`badge ${t.verdict === "PASS" ? "success" : "danger"}`}>
              <span aria-hidden="true">{t.verdict === "PASS" ? "✓" : "✕"}</span> review {t.verdict}
            </span>
          )}
        </span>
        <span className="task-title">{t.title}</span>
        {(t.assignee || t.branch || working.length > 0) && (
          <span className="task-row task-meta">
            {t.assignee && <span className="muted">@{t.assignee}</span>}
            {t.branch && (
              <span className="muted task-branch">
                <GitBranch size={12} aria-hidden="true" />
                <span className="truncate">{t.branch.replace(/^hivemind\//, "")}</span>
              </span>
            )}
            {working.length > 0 && (
              <span title={`${working.join(", ")} working on it`}>
                <Status status="working" kind="agent" />
              </span>
            )}
          </span>
        )}
        {t.needs_you.length > 0 && (
          <span className="task-needs">
            <CircleAlert size={12} aria-hidden="true" />
            <span className="truncate">
              <span className="sr-only">Needs you: </span>
              {t.needs_you[t.needs_you.length - 1].replace(/.*! needs you:?\s*/i, "")}
            </span>
          </span>
        )}
      </button>
      <span className="task-move">
        <Menu
          title="Move to…"
          trigger={
            <>
              <ArrowRightLeft size={14} aria-hidden="true" />
              <span className="sr-only">
                Move #{t.id} {t.title} to…
              </span>
            </>
          }
          items={columns.map((c) => ({ label: c, onClick: () => onMove(c) }))}
        />
      </span>
    </Card>
  );
}

type Tab = "board" | "build";

export function BoardView() {
  const slug = useApp((s) => s.slug)!;
  const view = useApp((s) => s.view);
  const setView = useApp((s) => s.setView);
  const setToolsOpen = useApp((s) => s.setToolsOpen);
  const tab: Tab = view === "build" ? "build" : "board";
  const { openTask, showTask } = useApp(useShallow((s) => ({ openTask: s.openTask, showTask: s.showTask })));
  const openNamed = useDialogs((s) => s.openNamed);
  const { data, isLoading, error, refetch } = useTasks(slug);
  const { data: agents } = useAgents(slug);
  const [filter, setFilter] = useState("");
  const [over, setOver] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(true);
  const board = useRef<HTMLDivElement>(null);
  const { onKeyDown } = useRoving(board, { orientation: "grid", selector: ".task-open", loop: false });
  const moved = useRef<{ id: number; status: string } | null>(null);

  useEffect(() => {
    const m = moved.current;
    if (!m || data?.tasks.find((t) => t.id === m.id)?.status !== m.status) return;
    moved.current = null;
    board.current?.querySelector<HTMLElement>(`.task-open[data-task="${m.id}"]`)?.focus();
  }, [data]);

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
    moved.current = { id, status };
    const res = await run(() => api().post(`${ws(slug)}/tasks/${id}/move`, { status }), { invalidate: taskKeys(slug), failed: `Couldn't move task #${id}` });
    if (res === undefined) moved.current = null;
  };

  const newTask = { label: "New task…", keys: "Ctrl+Shift+N", onClick: () => openNamed("new-task") };
  const columns = (data?.columns ?? []).filter((c) => showDone || c.title !== "Done");
  const empty = !!data && data.tasks.length === 0;

  const tabs = (
    <div className="view-tabs">
      <SegmentedControl<Tab>
        label="Tasks sections"
        value={tab}
        onChange={(t) => setView(t)}
        options={[
          { value: "board", label: "Board" },
          { value: "build", label: "Build" },
        ]}
      />
    </div>
  );

  if (tab === "build")
    return (
      <div className="view board-view">
        <PageHeader
          title="Tasks"
          subtitle="Workflow buttons, Autopilot and the Beads backlog"
          actions={
            <Button size="lg" onClick={() => setToolsOpen(true)} title="Environment and tools status">
              <Wrench size={14} aria-hidden="true" /> Tools
            </Button>
          }
        />
        {tabs}
        <BuildPanel />
      </div>
    );

  return (
    <div className="view board-view">
      <PageHeader
        title="Tasks"
        subtitle={data ? `${data.tasks.length} ${plural(data.tasks.length)} on the board` : undefined}
        actions={
          <>
            <div className="row board-filter">
              <Search size={13} aria-hidden="true" />
              <input className="input" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter tasks" aria-label="Filter tasks" />
            </div>
            <label className="row muted board-toggle">
              <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Done column
            </label>
            {!empty && (
              <Button variant="primary" size="lg" onClick={newTask.onClick} title="New task… (Ctrl+Shift+N)">
                <Plus size={14} aria-hidden="true" /> New task…
              </Button>
            )}
          </>
        }
      />
      {tabs}
      {data?.errors.length ? (
        <div className="board-errors" role="status">
          <span aria-hidden="true">! </span>Skipped task files with errors: {data.errors.join("; ")}
        </div>
      ) : null}
      <div className="board-body" data-scroll-2d="">
        {isLoading && (
          <div className="board-loading" aria-busy="true">
            <span className="sr-only">Loading Board…</span>
            <div className="spinner" aria-hidden="true" />
          </div>
        )}
        {!data && error && (
          <div className="board-error" role="alert">
            <h2>Couldn't load the tasks</h2>
            <p className="selectable">{errorText(error)}</p>
            <Button onClick={() => void refetch()}>Try again</Button>
          </div>
        )}
        {empty && <EmptyState icon={<Plus size={22} />} title="No tasks yet" body="Tasks you or Claude create show up here." action={newTask} />}
        {data && !empty && (
          <div className="board" ref={board} onKeyDown={onKeyDown}>
            {columns.map((c) => {
              const rows = tasks.filter((t) => c.statuses.includes(t.status)).sort((a, b) => b.id - a.id);
              const others = data.columns.map((o) => o.title).filter((o) => o !== c.title && COLUMN_STATUS[o]);
              const id = `board-col-${c.title.replace(/\W+/g, "-").toLowerCase()}`;
              return (
                <section
                  key={c.title}
                  aria-labelledby={id}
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
                    const tid = Number(e.dataTransfer.getData("text/hivemind-task"));
                    if (tid) void move(tid, c.title);
                  }}
                >
                  <h2 id={id}>
                    <span>{c.title}</span>
                    <span className="badge">
                      {rows.length}
                      <span className="sr-only"> {plural(rows.length)}</span>
                    </span>
                  </h2>
                  {rows.length > 0 ? (
                    <ul className="board-cards">
                      {rows.map((t) => (
                        <TaskCard key={t.id} t={t} working={workingOn.get(t.id) ?? []} columns={others} onOpen={() => showTask(t.id)} onMove={(col) => void move(t.id, col)} />
                      ))}
                    </ul>
                  ) : (
                    <p className="board-empty">No tasks</p>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>
      {openTask !== null && <TaskDrawer id={openTask} onClose={() => showTask(null)} />}
    </div>
  );
}
