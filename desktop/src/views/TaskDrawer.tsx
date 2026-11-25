import { Check, CheckCheck, CircleAlert, GitBranch, MessageSquarePlus, Send, Sparkles } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Markdown } from "@/components/Markdown";
import { Conversation } from "@/components/ReviewComments";
import { Drawer } from "@/components/shell/Drawer";
import { Status } from "@/components/Status";
import { Tabs } from "@/components/Tabs";
import { api, ws } from "@/lib/api";
import { emit } from "@/lib/bus";
import { confirm, prompt } from "@/lib/dialogs";
import { clockTime, STATUS_LABEL } from "@/lib/format";
import { taskKeys, useTask } from "@/lib/queries";
import { useComments } from "@/lib/reviews";
import { errorText, run } from "@/lib/toast";
import type { TaskDetail, TaskStatus } from "@/lib/types";
import { useApp } from "@/store";
import "./TaskDrawer.css";

type Tab = "details" | "plan" | "conversation" | "log" | "activity" | "messages" | "file";

const SECTION_ORDER = ["Goal", "Acceptance criteria", "Summary", "Review", "User notes"];

function Actions({ t, slug }: { t: TaskDetail; slug: string }) {
  const base = `${ws(slug)}/tasks/${t.id}`;
  const planStage = t.status === "planning" || t.status === "plan_review";
  const reviewStage = t.status === "in_review" || t.status === "needs_approval";

  const handToClaude = () => {
    const verb = t.status === "backlog" ? "Work on" : t.status === "changes_requested" ? "Address the requested changes on" : "Continue";
    emit("terminal:send", { text: `${verb} Hivemind task #${t.id}: ${t.title}`, submit: true });
  };

  const approve = async () => {
    const override = t.verdict !== "PASS";
    const ok = await confirm({
      title: t.branch ? `Merge ${t.branch} and finish task #${t.id}?` : `Approve task #${t.id}?`,
      body: override ? "The review verdict is not PASS. You are approving it anyway." : t.branch ? "Hivemind merges the task branch into your base branch with --no-ff." : undefined,
      confirmLabel: override ? "Approve anyway" : t.branch ? "Merge and approve" : "Approve",
      tone: override ? "warning" : "default",
    });
    if (ok) await run(() => api().post(`${base}/approve`, { override }), { failed: `Couldn't approve task #${t.id}`, invalidate: [...taskKeys(slug), ["git", slug]] });
  };

  const requestChanges = async () => {
    const text = await prompt({
      title: `Request changes on task #${t.id}`,
      body: planStage ? "The plan goes back to planning." : "The task goes back to the manager with your notes.",
      confirmLabel: "Send",
      input: { label: "What should change?", multiline: true, placeholder: "Use the existing Button component instead of a new one" },
    });
    if (text) await run(() => api().post(`${base}/request-changes`, { text, what: planStage ? "plan" : "code" }), { failed: `Couldn't request changes on task #${t.id}`, invalidate: taskKeys(slug) });
  };

  const addNote = async () => {
    const text = await prompt({ title: `Note for task #${t.id}`, confirmLabel: "Add note", input: { label: "Note (the manager reads User notes)", multiline: true } });
    if (text) await run(() => api().post(`${base}/notes`, { text }), { failed: "Couldn't save the note", invalidate: taskKeys(slug) });
  };

  return (
    <div className="drawer-actions">
      <button className="btn primary" onClick={handToClaude} title="Send this task to the manager in the Claude panel">
        <Sparkles size={14} /> {t.status === "backlog" ? "Hand to Claude" : "Nudge Claude"}
      </button>
      {planStage && t.plan && !t.plan_approved && (
        <button className="btn success" onClick={() => void run(() => api().post(`${base}/approve-plan`), { failed: `Couldn't approve the plan for task #${t.id}`, invalidate: taskKeys(slug) })}>
          <Check size={14} /> Approve plan
        </button>
      )}
      {reviewStage && (
        <button className={`btn ${t.verdict === "PASS" ? "success" : ""}`} onClick={() => void approve()}>
          <CheckCheck size={14} /> {t.verdict === "PASS" ? (t.branch ? "Merge and approve" : "Approve") : "Approve anyway"}
        </button>
      )}
      {(planStage || reviewStage) && (
        <button className="btn" onClick={() => void requestChanges()}>
          <Send size={14} /> Request changes
        </button>
      )}
      <button className="btn ghost" onClick={() => void addNote()}>
        <MessageSquarePlus size={14} /> Note
      </button>
      {t.needs_you.length > 0 && (
        <button className="btn ghost" onClick={() => void run(() => api().post(`${base}/resolve`), { failed: `Couldn't mark task #${t.id} resolved`, invalidate: taskKeys(slug) })}>
          <CircleAlert size={14} /> Mark resolved
        </button>
      )}
      <div className="grow" />
      <select
        className="select drawer-status"
        aria-label="Status"
        value={t.status}
        onChange={async (e) => {
          const status = e.target.value as TaskStatus;
          if (status === "done" || status === "needs_approval") {
            const ok = await confirm({ title: `Move task #${t.id} to ${STATUS_LABEL[status]}?`, confirmLabel: "Move" });
            if (!ok) return;
          }
          await run(() => api().post(`${base}/move`, { status }), { failed: `Couldn't move task #${t.id}`, invalidate: taskKeys(slug) });
        }}
        title="Move to another status"
      >
        {(Object.keys(STATUS_LABEL) as TaskStatus[]).map((s) => (
          <option key={s} value={s}>
            {STATUS_LABEL[s]}
          </option>
        ))}
      </select>
    </div>
  );
}

export function TaskDrawer({ id, onClose }: { id: number; onClose: () => void }) {
  const slug = useApp((s) => s.slug)!;
  const { data: t, isLoading, error, refetch } = useTask(slug, id);
  const [tab, setTab] = useState<Tab>("details");
  const { data: comments } = useComments(slug, id);

  useEffect(() => setTab("details"), [id]);

  const tabs: [Tab, string, number?][] = [
    ["details", "Details"],
    ["plan", "Plan"],
    ["conversation", "Conversation", (comments?.open ?? 0) + (comments?.pending ?? 0)],
    ["log", "Log", t?.log.length],
    ["activity", "Activity", t?.events.length],
    ["messages", "Messages", t?.messages.length],
    ["file", "File"],
  ];

  return (
    <Drawer open id="task-drawer" title={t?.title ?? `Task #${id}`} onClose={onClose}>
      <div className="drawer-head">
        <span className="mono muted">#{id}</span>
        {t && <Status status={t.status} kind="task" />}
        {t?.verdict && (
          <span className={`badge ${t.verdict === "PASS" ? "success" : "danger"}`}>
            <span aria-hidden="true">{t.verdict === "PASS" ? "✓" : "✕"}</span> review {t.verdict}
          </span>
        )}
        {t?.plan_approved && (
          <span className="badge success">
            <span aria-hidden="true">✓</span> plan approved
          </span>
        )}
      </div>
      {isLoading && (
        <div className="empty" aria-busy="true">
          <span className="sr-only">Loading task #{id}…</span>
          <div className="spinner" aria-hidden="true" />
        </div>
      )}
      {error && (
        <div className="empty" role="alert">
          <p>Couldn't load task #{id}.</p>
          <p className="selectable">{errorText(error)}</p>
          <button className="btn" onClick={() => void refetch()}>
            Try again
          </button>
        </div>
      )}
      {t && (
        <>
          <div className="drawer-meta">
            <span>{t.kind === "dev" ? "Dev task" : "Quick task"}</span>
            {t.assignee && <span>Assigned to @{t.assignee}</span>}
            {t.branch && (
              <span className="drawer-branch">
                <GitBranch size={12} aria-hidden="true" /> <span className="mono">{t.branch}</span>
              </span>
            )}
            {t.created && <span>Created {t.created.slice(0, 10)}</span>}
          </div>
          {t.needs_you.length > 0 && (
            <div className="drawer-needs">
              {t.needs_you.map((n, i) => (
                <div key={i} className="row">
                  <CircleAlert size={14} aria-hidden="true" /> <span className="sr-only">Needs you: </span>
                  <span className="selectable">{n.replace(/^.*?! needs you:?\s*/i, "")}</span>
                </div>
              ))}
            </div>
          )}
          <Actions t={t} slug={slug} />
          <Tabs
            label="Task sections"
            className="drawer-tabs"
            panelClassName="drawer-body"
            value={tab}
            onChange={setTab}
            tabs={tabs.map(([key, label, n]): [Tab, ReactNode] => [
              key,
              <>
                {label}
                {n ? <span className="badge">{n}</span> : null}
              </>,
            ])}
          >
            {tab === "details" &&
              (SECTION_ORDER.some((s) => t.sections[s]?.trim()) ? (
                SECTION_ORDER.filter((s) => t.sections[s]?.trim()).map((s) => (
                  <section key={s}>
                    <h3 className="section-title">{s}</h3>
                    <Markdown text={t.sections[s]} />
                  </section>
                ))
              ) : (
                <div className="muted">No details yet. The manager fills in the goal and criteria when it plans the task.</div>
              ))}
            {tab === "plan" && (t.plan ? <Markdown text={t.plan} /> : <div className="muted">No plan yet. Dev tasks get a plan before any code is written.</div>)}
            {tab === "conversation" && <Conversation slug={slug} t={t} target="all" />}
            {tab === "log" &&
              (t.log.length ? (
                <ol className="drawer-log selectable">
                  {t.log.map((l, i) => (
                    <li key={i} className={/! needs you/i.test(l) ? "needs" : ""}>
                      {l.replace(/^- /, "")}
                    </li>
                  ))}
                </ol>
              ) : (
                <div className="muted">Nothing logged yet.</div>
              ))}
            {tab === "activity" &&
              (t.events.length ? (
                <div className="drawer-events">
                  {t.events
                    .slice()
                    .reverse()
                    .map((e, i) => (
                      <div key={i} className="row">
                        <span className="mono muted">{clockTime(e.ts)}</span>
                        <b>{e.agent}</b>
                        <span className="truncate grow" title={e.text}>
                          {e.text}
                        </span>
                      </div>
                    ))}
                </div>
              ) : (
                <div className="muted">No activity for this task yet.</div>
              ))}
            {tab === "messages" &&
              (t.messages.length ? (
                t.messages.map((m, i) => (
                  <div key={i} className="drawer-msg card">
                    <div className="row muted drawer-msg-head">
                      <b>{m.sender}</b> → {m.recipient}
                      <div className="grow" />
                      {clockTime(m.ts)}
                    </div>
                    <Markdown text={m.body} />
                  </div>
                ))
              ) : (
                <div className="muted">No messages about this task.</div>
              ))}
            {tab === "file" && (
              <>
                <div className="hint mono">{t.path}</div>
                <pre className="drawer-raw selectable">{t.markdown}</pre>
              </>
            )}
          </Tabs>
        </>
      )}
    </Drawer>
  );
}
