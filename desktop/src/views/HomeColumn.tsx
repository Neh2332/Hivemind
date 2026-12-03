import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { approvalAsk, decide } from "@/components/ApprovalWatcher";
import { api, ws } from "@/lib/api";
import { emit } from "@/lib/bus";
import { keysFor, useOverview, useApprovals, useShells } from "@/lib/queries";
import { run } from "@/lib/toast";
import type { Agent, Shell } from "@/lib/types";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { AgentRow, ApprovalCard, Button, Card } from "@/ui";
import { type NoteMeta, SAVE_SYMBOL, saveStatus, useNoteDraft } from "./noteDraft";
import { agentLook, agentTask } from "./team/agentLook";
import { useShellOutput } from "./team/ShellPanel";
import { SHELL_STATUS, sortShells } from "./team/shells";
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

const SHELLS_SHOWN = 3;
const SHELL_LINES = 4;

function ShellRow({ slug, shell }: { slug: string; shell: Shell }) {
  const running = shell.status === "running";
  const out = useShellOutput(slug, shell.id, running);
  const st = SHELL_STATUS[shell.status];
  const last = out.text.trimEnd().split("\n").slice(-SHELL_LINES).join("\n");
  return (
    <li className="home-col-shell">
      <div className="home-col-shell-head">
        <span className="home-col-shell-title truncate" title={shell.command}>
          {shell.label || shell.title}
        </span>
        <span className={`home-col-shell-status ${shell.status}`}>
          <span aria-hidden="true">{st.symbol}</span> {st.word}
        </span>
      </div>
      <pre className="home-col-shell-out selectable" role="region" aria-label={`Latest output of ${shell.label || shell.title}`} tabIndex={0}>
        {out.error ? `Couldn't read the output: ${out.error}` : out.missing ? "The output is no longer available." : last || (running ? "Waiting for output…" : "Nothing was printed.")}
      </pre>
    </li>
  );
}

function Shells({ slug }: { slug: string }) {
  const { data, isError } = useShells(slug);
  const setView = useApp((s) => s.setView);
  const all = sortShells(data ?? []);
  const running = all.filter((s) => s.status === "running").length;
  return (
    <Card as="section" aria-labelledby="home-col-shells" className="home-col-card">
      <div className="home-col-head">
        <h2 id="home-col-shells">Shells</h2>
        <Button size="sm" onClick={() => setView("run")}>
          All shells
        </Button>
      </div>
      {isError ? (
        <p className="home-col-empty" role="alert">
          Couldn't load the shells.
        </p>
      ) : !data ? (
        <p className="home-col-empty">Loading shells…</p>
      ) : all.length === 0 ? (
        <p className="home-col-empty">No shells yet. Dev servers and other commands Claude runs in the background show up here.</p>
      ) : (
        <>
          <p className="home-col-empty">
            {running} running, {all.length - running} ended
          </p>
          <ul className="home-col-shells" aria-label="Shells">
            {all.slice(0, SHELLS_SHOWN).map((s) => (
              <ShellRow key={s.id} slug={slug} shell={s} />
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

export function HomeColumn() {
  const slug = useApp((s) => s.slug);
  if (!slug) return null;
  return (
    <section className="home-col" aria-label="Workspace status">
      <Approvals slug={slug} />
      <Agents slug={slug} />
      <Notes slug={slug} />
      <Shells slug={slug} />
    </section>
  );
}
