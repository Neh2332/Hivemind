import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { approvalAsk, decide } from "@/components/ApprovalWatcher";
import { useChanges } from "@/chat/changes";
import { chatAgents, fileChanges, isAgentTool, latestTodos, managerStatus, relPath, runningAgents, workingText } from "@/chat/derive";
import { claimKey, useChatClaims } from "@/chat/claims";
import { useStateLook } from "@/chat/look";
import { usePicked, useRoot } from "@/chat/pick";
import { useChat } from "@/chat/store";
import type { ChatItem } from "@/chat/types";
import { api, ws } from "@/lib/api";
import { emit } from "@/lib/bus";
import { keysFor, useOverview, useApprovals, useShells } from "@/lib/queries";
import { run } from "@/lib/toast";
import type { Agent, Shell } from "@/lib/types";
import { useApp } from "@/store";
import { CircleStop, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { AgentRow, ApprovalCard, Button, PlanStep, type PlanStepState } from "@/ui";
import { type NoteMeta, SAVE_SYMBOL, saveStatus, useNoteDraft } from "./noteDraft";
import { agentLook, agentTask } from "./team/agentLook";
import { useShellOutput } from "./team/ShellPanel";
import { SHELL_STATUS, sortShells, stopShell } from "./team/shells";
import "./HomeColumn.css";

const EMPTY_ITEMS: Record<string, ChatItem> = {};
const EMPTY_ORDER: string[] = [];
const STEP: Record<string, PlanStepState> = { pending: "todo", in_progress: "active", completed: "done" };

function Head({ id, title, children }: { id: string; title: string; children?: React.ReactNode }) {
  return (
    <div className="sp-head">
      <h2 id={id} className="sp-label">
        {title}
      </h2>
      {children}
    </div>
  );
}

function Link({ onClick, children }: { onClick: () => void; children: string }) {
  return (
    <Button size="sm" className="sp-link" onClick={onClick}>
      {children}
    </Button>
  );
}

function Approvals({ slug }: { slug: string }) {
  const { data } = useApprovals(slug);
  const claimed = useChatClaims((s) => s.ids);
  const open = (data ?? []).filter((a) => !(claimKey(slug, a.id) in claimed));
  if (!open.length) return null;
  return (
    <section className="sp-approvals" aria-label="Waiting for approval">
      {open.map((a) => (
        <ApprovalCard key={a.id} title={approvalAsk(a)} command={a.detail} onApprove={() => void decide(slug, a, "approve")} onSecondary={() => void decide(slug, a, "reject")} />
      ))}
    </section>
  );
}

const OVERVIEW_SHOWN = 6;

const hiddenSince = (at: number | undefined, lastTs: number | null) => at !== undefined && (lastTs ?? 0) * 1000 <= at;

function RemoveAgent({ name, onRemove }: { name: string; onRemove: () => void }) {
  return (
    <Button size="sm" className="sp-agent-remove" aria-label={`Remove ${name} from the list`} title="Remove from the list" onClick={onRemove}>
      <X size={14} aria-hidden="true" />
    </Button>
  );
}

function Team({ slug }: { slug: string }) {
  const { data: ov } = useOverview(slug);
  const { data: all } = useApprovals(slug);
  const claimed = useChatClaims((s) => s.ids);
  const approvals = useMemo(() => (all ?? []).filter((a) => claimKey(slug, a.id) in claimed), [all, claimed, slug]);
  const { setView, showTask, hidden, hideAgent } = useApp(useShallow((s) => ({ setView: s.setView, showTask: s.showTask, hidden: s.hiddenAgents, hideAgent: s.hideAgent })));
  const items = useChat((s) => s.chats[slug]?.items) ?? EMPTY_ITEMS;
  const order = useChat((s) => s.chats[slug]?.order) ?? EMPTY_ORDER;
  const state = useChat((s) => s.chats[slug]?.state.state);
  const look = useStateLook(slug);
  const root = useRoot(slug);
  const pick = usePicked((s) => s.pick);
  const chatSubs = useMemo(() => chatAgents(order, items, approvals, root), [order, items, approvals, root]);
  const subs = chatSubs.filter((a) => !(`${slug}:${a.id}` in hidden));
  const working = useMemo(() => runningAgents(order, items).length, [order, items]);

  const managerTask = state === "running" ? workingText(working) : look.word === "Idle" ? undefined : look.word;
  const names = new Set(chatSubs.map((s) => s.name));
  const descs = useMemo(() => new Set(order.map((id) => items[id]).filter((it) => it && isAgentTool(it)).map((it) => (it.tool?.input as { description?: string } | undefined)?.description)), [order, items]);
  const others = (ov?.agents ?? []).filter((a) => a.kind !== "manager" && !names.has(a.name) && !(a.description && descs.has(a.description)) && !hiddenSince(hidden[`${slug}:${a.id}`], a.last_ts)).slice(0, OVERVIEW_SHOWN);

  const remove = (id: string) => {
    if (root === id) pick(slug, null);
    hideAgent(slug, id);
  };

  const open = (a: Agent) => {
    if (a.task) {
      setView("board");
      showTask(a.task);
    } else setView("team");
  };

  return (
    <section aria-labelledby="sp-team" className="sp-section">
      <Head id="sp-team" title="Team">
        <Link onClick={() => setView("team")}>Manage</Link>
      </Head>
      <ul className="sp-agents" aria-label="Agents">
        <li>
          <AgentRow
            name="Manager"
            task={managerTask}
            status={managerStatus(state ?? "idle")}
            selected={root === null}
            onSelect={() => {
              pick(slug, null);
              emit("terminal:focus");
            }}
          />
        </li>
        {subs.map((a) => (
          <li key={a.id} className="sp-agent">
            <AgentRow name={a.name} task={a.task} status={a.status} selected={root === a.id} onSelect={() => pick(slug, a.id)} />
            <RemoveAgent name={a.name} onRemove={() => remove(a.id)} />
          </li>
        ))}
        {others.map((a) => {
          const status = agentLook(a);
          return (
            <li key={a.id} className="sp-agent">
              <AgentRow name={a.name} task={agentTask(a)} status={status.status} label={status.word} onSelect={() => open(a)} />
              <RemoveAgent name={a.name} onRemove={() => remove(a.id)} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Plan({ slug }: { slug: string }) {
  const items = useChat((s) => s.chats[slug]?.items) ?? EMPTY_ITEMS;
  const order = useChat((s) => s.chats[slug]?.order) ?? EMPTY_ORDER;
  const todos = useMemo(() => latestTodos(order, items), [order, items]);
  if (!todos.some((t) => t.status !== "completed")) return null;
  return (
    <section aria-labelledby="sp-plan" className="sp-section">
      <Head id="sp-plan" title="Plan" />
      <div className="sp-steps">
        {todos.map((t, i) => (
          <PlanStep key={i} readOnly text={t.status === "in_progress" ? t.activeForm : t.content} state={STEP[t.status]} />
        ))}
      </div>
    </section>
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
      <p className="sp-note-name">{loaded ? title || "Untitled" : "Loading the note…"}</p>
      <label htmlFor={bodyId} className="sr-only">
        Note text
      </label>
      <textarea
        id={bodyId}
        ref={field}
        className="textarea sp-note"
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
      <span className={`sp-note-status ${state}`} role="status">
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
      <textarea id={bodyId} className="textarea sp-note" value="" spellCheck placeholder="Jot down thoughts while you prompt. Your first note is saved as you type." onChange={(e) => onFirst(e.target.value)} />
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
    <section aria-labelledby="sp-notes" className="sp-section">
      <Head id="sp-notes" title="Notes">
        <div className="sp-links">
          <Link onClick={() => void create("")}>New note</Link>
          <Link onClick={() => setView("notes")}>All notes</Link>
        </div>
      </Head>
      {id ? (
        <NoteBox key={id} slug={slug} id={id} focus={picked?.id === id && picked.focus} onSaved={refresh} />
      ) : isError ? (
        <p className="sp-empty" role="alert">
          Couldn't load your notes.
        </p>
      ) : notes ? (
        <EmptyNote onFirst={(text) => void create(text)} />
      ) : (
        <p className="sp-empty">Loading notes…</p>
      )}
    </section>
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
    <li className="sp-shell">
      <div className="sp-shell-head">
        <span className="sp-shell-title truncate" title={shell.command}>
          {shell.label || shell.title}
        </span>
        <span className={`sp-shell-status ${shell.status}`}>
          <span aria-hidden="true">{st.symbol}</span> {st.word}
        </span>
        {running && (
          <Button size="sm" onClick={() => void stopShell(slug, shell)} aria-label={`Stop ${shell.label || shell.title}`}>
            <CircleStop size={13} aria-hidden="true" /> Stop
          </Button>
        )}
      </div>
      <pre className="sp-shell-out selectable" role="region" aria-label={`Latest output of ${shell.label || shell.title}`} tabIndex={0}>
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
    <section aria-labelledby="sp-shells" className="sp-section">
      <Head id="sp-shells" title="Shells">
        <Link onClick={() => setView("run")}>All shells</Link>
      </Head>
      {isError ? (
        <p className="sp-empty" role="alert">
          Couldn't load the shells.
        </p>
      ) : !data ? (
        <p className="sp-empty">Loading shells…</p>
      ) : all.length === 0 ? (
        <p className="sp-empty">No shells yet. Dev servers and other commands Claude runs in the background show up here.</p>
      ) : (
        <>
          <p className="sp-empty">
            {running} running, {all.length - running} ended
          </p>
          <ul className="sp-shells" aria-label="Shells">
            {all.slice(0, SHELLS_SHOWN).map((s) => (
              <ShellRow key={s.id} slug={slug} shell={s} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function ChangedFiles({ slug }: { slug: string }) {
  const { data: ov } = useOverview(slug);
  const items = useChat((s) => s.chats[slug]?.items) ?? EMPTY_ITEMS;
  const order = useChat((s) => s.chats[slug]?.order) ?? EMPTY_ORDER;
  const files = useMemo(() => fileChanges(order, items, "chat"), [order, items]);
  if (!files.length) return null;
  return (
    <section aria-labelledby="sp-changes" className="sp-section">
      <Head id="sp-changes" title="Changed files" />
      <ul className="sp-files">
        {files.map((f) => {
          const rel = relPath(f.path, ov?.root);
          return (
            <li key={f.path}>
              <button type="button" className="sp-file" onClick={() => useChanges.getState().openAt(slug, f.path)}>
                <span className="sp-file-path truncate" aria-hidden="true">
                  {rel}
                </span>
                <span className="sp-file-add" aria-hidden="true">
                  +{f.stat.add}
                </span>
                <span className="sp-file-del" aria-hidden="true">
                  −{f.stat.del}
                </span>
                <span className="sr-only">
                  Review changes to {rel}, {f.stat.add} added, {f.stat.del} removed
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function HomeColumn() {
  const slug = useApp((s) => s.slug);
  if (!slug) return null;
  return (
    <div className="session-panel">
      <Approvals slug={slug} />
      <Team slug={slug} />
      <Plan slug={slug} />
      <Notes slug={slug} />
      <Shells slug={slug} />
      <ChangedFiles slug={slug} />
    </div>
  );
}
