import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { approvalAsk, decide } from "@/components/ApprovalWatcher";
import { api, ws } from "@/lib/api";
import { emit } from "@/lib/bus";
import { keysFor, useOverview, useApprovals, useTasks } from "@/lib/queries";
import { usePulls } from "@/lib/scm";
import { run } from "@/lib/toast";
import type { Agent } from "@/lib/types";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { AgentRow, ApprovalCard, Button, Card, StatTile } from "@/ui";
import { type NoteMeta, SAVE_SYMBOL, saveStatus, useNoteDraft } from "./noteDraft";
import { agentLook, agentTask } from "./team/agentLook";
import "./HomeColumn.css";

function Approvals({ slug }: { slug: string }) {
  const { data } = useApprovals(slug);
  if (!data?.length) return null;
  return (
    <section className="home-col-approvals" aria-label="Waiting for approval">
      {data.map((a) => (
        <ApprovalCard key={a.id} title={approvalAsk(a)} command={a.detail} onApprove={() => void decide(slug, a, "approve")} onSecondary={() => void decide(slug, a, "reject")} />
      ))}
    </section>
  );
}

function Agents({ slug }: { slug: string }) {
  const { data: ov } = useOverview(slug);
  const { setView, showTask } = useApp(useShallow((s) => ({ setView: s.setView, showTask: s.showTask })));
  const agents = (ov?.agents ?? []).slice(0, 6);

  const open = (a: Agent) => {
    if (a.kind === "manager") emit("terminal:focus");
    else if (a.task) {
      setView("board");
      showTask(a.task);
    } else setView("team");
  };

  return (
    <Card as="section" aria-labelledby="home-col-agents" className="home-col-card">
      <div className="home-col-head">
        <h2 id="home-col-agents">Agents</h2>
        <Button size="sm" onClick={() => setView("team")}>
          All agents
        </Button>
      </div>
      {agents.length === 0 ? (
        <p className="home-col-empty">{ov ? "No agents are running. Ask Claude for something and its subagents show up here." : "Loading agents…"}</p>
      ) : (
        <ul className="home-col-agents" aria-label="Agents">
          {agents.map((a) => {
            const look = agentLook(a);
            return (
              <li key={a.id}>
                <AgentRow name={a.name} task={agentTask(a)} status={look.status} label={look.word} onSelect={() => open(a)} />
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function NoteBox({ slug, id, focus, onSaved }: { slug: string; id: string; focus: boolean; onSaved: () => void }) {
  const bodyId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const { title, body, setBody, loaded, state, savedAt, save, changed } = useNoteDraft(slug, id, onSaved);
  useEffect(() => {
    const el = field.current;
    if (focus && loaded && el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, [focus, loaded]);
  return (
    <>
      <p className="home-col-note-name">{loaded ? title || "Untitled" : "Loading the note…"}</p>
      <label htmlFor={bodyId} className="sr-only">
        Note text
      </label>
      <textarea
        id={bodyId}
        ref={field}
        className="textarea home-col-note"
        value={body}
        disabled={!loaded}
        spellCheck
        placeholder="Jot down thoughts while you prompt."
        onChange={(e) => {
          setBody(e.target.value);
          changed();
        }}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            void save();
          }
        }}
      />
      <span className={`home-col-note-status ${state}`} role="status">
        <span aria-hidden="true">{SAVE_SYMBOL[state]}</span> {saveStatus(state, savedAt)}
      </span>
    </>
  );
}

function EmptyNote({ onFirst }: { onFirst: (text: string) => void }) {
  const bodyId = useId();
  return (
    <>
      <label htmlFor={bodyId} className="sr-only">
        Note text
      </label>
      <textarea id={bodyId} className="textarea home-col-note" value="" spellCheck placeholder="Jot down thoughts while you prompt. Your first note is saved as you type." onChange={(e) => onFirst(e.target.value)} />
    </>
  );
}

function Notes({ slug }: { slug: string }) {
  const qc = useQueryClient();
  const setView = useApp((s) => s.setView);
  const base = `${ws(slug)}/notes`;
  const { data: notes, isError } = useQuery({ queryKey: ["notes", slug], queryFn: () => api().get<NoteMeta[]>(base) });
  const [picked, setPicked] = useState<{ id: string; focus: boolean } | null>(null);
  const refresh = useCallback(() => void qc.invalidateQueries({ queryKey: ["notes", slug] }), [qc, slug]);
  const latest = [...(notes ?? [])].sort((a, b) => b.updated - a.updated)[0];
  const id = picked && notes?.some((n) => n.id === picked.id) ? picked.id : latest?.id;

  const creating = useRef(false);

  const create = async (body: string) => {
    if (creating.current) return;
    creating.current = true;
    const n = await run(() => api().post<NoteMeta>(base, { title: "Untitled", body }), { quiet: true, failed: "Couldn't create a note", invalidate: keysFor(slug, "notes") });
    creating.current = false;
    if (n) setPicked({ id: n.id, focus: true });
  };

  return (
    <Card as="section" aria-labelledby="home-col-notes" className="home-col-card">
      <div className="home-col-head">
        <h2 id="home-col-notes">Notes</h2>
        <div className="home-col-actions">
          <Button size="sm" onClick={() => void create("")}>
            New note
          </Button>
          <Button size="sm" onClick={() => setView("notes")}>
            All notes
          </Button>
        </div>
      </div>
      {id ? (
        <NoteBox key={id} slug={slug} id={id} focus={picked?.id === id && picked.focus} onSaved={refresh} />
      ) : isError ? (
        <p className="home-col-empty" role="alert">
          Couldn't load your notes.
        </p>
      ) : notes ? (
        <EmptyNote onFirst={(text) => void create(text)} />
      ) : (
        <p className="home-col-empty">Loading notes…</p>
      )}
    </Card>
  );
}

function PlanTile({ slug }: { slug: string }) {
  const setView = useApp((s) => s.setView);
  const { data } = useTasks(slug);
  const total = data?.tasks.length ?? 0;
  const done = data?.tasks.filter((t) => t.status === "done").length ?? 0;
  return (
    <StatTile
      label="Plan"
      value={total ? `${done} of ${total}` : "None yet"}
      caption={total ? "tasks done" : data ? "No tasks in this workspace yet." : "Loading tasks…"}
      progress={total ? { value: done, max: total, label: "Tasks done" } : undefined}
      onOpen={() => setView("plans")}
    />
  );
}

function PullTile({ slug }: { slug: string }) {
  const setView = useApp((s) => s.setView);
  const { data } = usePulls(slug, "open");
  const count = data?.pulls.length ?? 0;
  const note = data?.error ? "GitHub isn't set up for this workspace." : data ? "open for this repository" : "Loading pull requests…";
  return <StatTile label="Pull requests" value={data && !data.error ? count : "—"} caption={note} onOpen={() => setView("github")} />;
}

export function HomeColumn() {
  const slug = useApp((s) => s.slug);
  if (!slug) return null;
  return (
    <section className="home-col" aria-label="Workspace status">
      <Approvals slug={slug} />
      <Agents slug={slug} />
      <Notes slug={slug} />
      <div className="home-col-tiles">
        <PlanTile slug={slug} />
        <PullTile slug={slug} />
      </div>
    </section>
  );
}
