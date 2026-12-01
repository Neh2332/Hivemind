import { PageHeader } from "@/components/shell/PageHeader";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Eye, Inbox, NotebookPen, Pencil, Plus, Search, Sparkles, Trash2 } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { Markdown } from "@/components/Markdown";
import { Segmented } from "@/components/Segmented";
import { api, ws } from "@/lib/api";
import { emit } from "@/lib/bus";
import { confirm } from "@/lib/dialogs";
import { timeAgo } from "@/lib/format";
import { keysFor } from "@/lib/queries";
import { useRoving } from "@/lib/roving";
import { errorText, run, toast } from "@/lib/toast";
import { useApp } from "@/store";
import "./NotesView.css";

export interface NoteMeta {
  id: string;
  title: string;
  updated: number;
  preview: string;
  size: number;
}

interface Note extends NoteMeta {
  body: string;
}

type SaveState = "saved" | "dirty" | "saving" | "error";

const SAVE_SYMBOL: Record<SaveState, string> = { saved: "✓", dirty: "●", saving: "↻", error: "✕" };

const lastKey = (slug: string) => `hivemind.note.${slug}`;
const remember = (slug: string, id: string | null) => {
  try {
    if (id) localStorage.setItem(lastKey(slug), id);
  } catch {
    /* storage unavailable */
  }
};
const recall = (slug: string) => {
  try {
    return localStorage.getItem(lastKey(slug));
  } catch {
    return null;
  }
};

function Editor({ slug, id, focus, onSaved, onDeleted }: { slug: string; id: string; focus: boolean; onSaved: () => void; onDeleted: () => void }) {
  const base = `${ws(slug)}/notes`;
  const bodyId = useId();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [state, setState] = useState<SaveState>("saved");
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ title, body });
  latest.current = { title, body };

  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    api()
      .get<Note>(`${base}/${id}`)
      .then((n) => {
        if (cancelled) return;
        setTitle(n.title);
        setBody(n.body);
        setSavedAt(n.updated);
        setState("saved");
        setLoaded(true);
      })
      .catch((e) => toast("error", "Couldn't open the note", errorText(e)));
    return () => {
      cancelled = true;
    };
  }, [base, id]);

  const save = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    setState("saving");
    try {
      const res = await api().request<NoteMeta>("PUT", `${base}/${id}`, latest.current);
      setSavedAt(res.updated);
      setState("saved");
      onSaved();
    } catch (e) {
      setState("error");
      toast("error", "Couldn't save the note", errorText(e));
    }
  }, [base, id, onSaved]);

  const changed = () => {
    setState("dirty");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), 700);
  };

  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current);
        void api().request("PUT", `${base}/${id}`, latest.current);
      }
    },
    [base, id],
  );

  if (!loaded)
    return (
      <div className="notes-loading" aria-busy="true">
        <span className="sr-only">Loading the note…</span>
        <div className="spinner" aria-hidden="true" />
      </div>
    );

  const status = state === "saving" ? "Saving…" : state === "dirty" ? "Unsaved" : state === "error" ? "Not saved" : savedAt ? `Saved ${timeAgo(savedAt)}` : "Saved";
  const name = title || "Untitled";

  const remove = async () => {
    const ok = await confirm({
      title: `Delete "${name}"?`,
      body: "It moves to .hivemind/notes/.trash in this workspace, so you can still get it back from there.",
      confirmLabel: "Delete",
      tone: "danger",
    });
    if (!ok) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    await run(() => api().del(`${base}/${id}`), { failed: `Couldn't delete "${name}"`, invalidate: keysFor(slug, "notes") });
    onDeleted();
  };

  return (
    <div className="note-editor">
      <div className="note-toolbar">
        <input
          className="note-title"
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            changed();
          }}
          placeholder="Untitled"
          aria-label="Note title"
        />
        <span className={`note-status ${state}`}>
          <span aria-hidden="true">{SAVE_SYMBOL[state]}</span> {status}
        </span>
        <Segmented
          label="Note view"
          className="is-quiet note-mode"
          value={mode}
          onChange={setMode}
          options={[
            {
              value: "edit",
              label: (
                <>
                  <Pencil size={13} aria-hidden="true" /> Edit
                </>
              ),
            },
            {
              value: "preview",
              label: (
                <>
                  <Eye size={13} aria-hidden="true" /> Preview
                </>
              ),
            },
          ]}
        />
        <button
          type="button"
          className="btn sm"
          title="Type this note into Claude's prompt (you press Enter)"
          onClick={() => emit("terminal:send", { text: `Notes: ${title}\n\n${body}`.trim() })}
          disabled={!body.trim()}
        >
          <Sparkles size={13} aria-hidden="true" /> Send to Claude
        </button>
        <button
          type="button"
          className="btn ghost icon sm"
          aria-label={`Copy ${name}`}
          title="Copy note"
          onClick={() => void navigator.clipboard.writeText(body).then(() => toast("info", "Copied", undefined, 1500))}
        >
          <Copy size={13} aria-hidden="true" />
        </button>
        <button type="button" className="btn ghost icon sm" aria-label={`Delete ${name}`} title="Delete note" onClick={() => void remove()}>
          <Trash2 size={13} aria-hidden="true" />
        </button>
      </div>
      {mode === "edit" ? (
        <>
          <label htmlFor={bodyId} className="sr-only">
            Note text
          </label>
          <textarea
            id={bodyId}
            className="note-body"
            value={body}
            autoFocus={focus}
            spellCheck
            placeholder={"Write anything: thoughts, ideas, decisions, things to check later.\n\nMarkdown works: # headings, - lists, **bold**, `code`."}
            onChange={(e) => {
              setBody(e.target.value);
              changed();
            }}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                void save();
              } else if (e.key === "Tab" && !e.shiftKey) {
                e.preventDefault();
                const el = e.currentTarget;
                const { selectionStart: a, selectionEnd: b } = el;
                const next = body.slice(0, a) + "  " + body.slice(b);
                setBody(next);
                changed();
                requestAnimationFrame(() => el.setSelectionRange(a + 2, a + 2));
              }
            }}
          />
        </>
      ) : (
        <div className="note-preview" role="region" aria-label={`Preview of ${name}`} tabIndex={0}>
          {body.trim() ? <Markdown text={body} /> : <span className="muted">Nothing written yet.</span>}
        </div>
      )}
    </div>
  );
}

export function NotesView({ title = "Notepad", tabs }: { title?: string; tabs?: ReactNode }) {
  const slug = useApp((s) => s.slug)!;
  const qc = useQueryClient();
  const base = `${ws(slug)}/notes`;
  const { data: notes, isLoading, isError, error, refetch } = useQuery({ queryKey: ["notes", slug], queryFn: () => api().get<NoteMeta[]>(base) });
  const [sel, setSel] = useState<string | null>(() => recall(slug));
  const [picked, setPicked] = useState(false);
  const [q, setQ] = useState("");
  const list = useRef<HTMLUListElement>(null);
  const roving = useRoving(list, { orientation: "vertical", selector: "button.note-item", loop: false });

  useEffect(() => {
    if (!notes) return;
    if (!sel || !notes.some((n) => n.id === sel)) setSel(notes[0]?.id ?? null);
  }, [notes, sel]);
  useEffect(() => remember(slug, sel), [slug, sel]);

  const refresh = useCallback(() => void qc.invalidateQueries({ queryKey: ["notes", slug] }), [qc, slug]);

  const open = (id: string) => {
    setSel(id);
    setPicked(true);
  };

  const create = async () => {
    const n = await run(() => api().post<NoteMeta>(base, { title: "Untitled", body: "" }), { quiet: true, failed: "Couldn't create a note", invalidate: keysFor(slug, "notes") });
    if (n) {
      open(n.id);
      refresh();
    }
  };

  const sorted = [...(notes ?? [])].sort((a, b) => (a.id === "inbox" ? -1 : b.id === "inbox" ? 1 : b.updated - a.updated));
  const shown = sorted.filter((n) => !q || `${n.title} ${n.preview}`.toLowerCase().includes(q.toLowerCase()));

  return (
    <div className="view">
      <PageHeader
        title={title}
        actions={
          <button type="button" className="btn primary" onClick={() => void create()}>
            <Plus size={14} aria-hidden="true" /> New note
          </button>
        }
      />
      {tabs}
      <div className="notes">
        <div className="notes-list">
          <h2 className="sr-only">Notes</h2>
          <div className="notes-search">
            <Search size={13} aria-hidden="true" />
            <input className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search notes" aria-label="Search notes" />
          </div>
          <p className="notes-hint">Private to this workspace. Claude only sees what you send it.</p>
          {isLoading && (
            <div className="notes-loading" aria-busy="true">
              <span className="sr-only">Loading Notepad…</span>
              <div className="spinner" aria-hidden="true" />
            </div>
          )}
          {isError && (
            <div role="alert" className="notes-error">
              <p>Couldn't load your notes. {errorText(error)}</p>
              <button type="button" className="btn sm" onClick={() => void refetch()}>
                Try again
              </button>
            </div>
          )}
          {shown.length > 0 && (
            <ul ref={list} className="notes-items" aria-label="Notes" onKeyDown={roving.onKeyDown}>
              {shown.map((n) => (
                <li key={n.id}>
                  <button type="button" className={`note-item${sel === n.id ? " active" : ""}`} aria-current={sel === n.id ? "true" : undefined} onClick={() => open(n.id)}>
                    {n.id === "inbox" ? <Inbox size={14} className="note-icon" aria-hidden="true" /> : <NotebookPen size={14} className="note-icon" aria-hidden="true" />}
                    <span className="note-item-text">
                      <span className="truncate note-item-title">{n.title || "Untitled"}</span>
                      <span className="truncate muted note-item-preview">{n.preview || "Empty"}</span>
                    </span>
                    <span className="muted note-item-time">{timeAgo(n.updated)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {notes && notes.length > 0 && shown.length === 0 && <p className="notes-hint">No notes match "{q}".</p>}
        </div>
        <section className="notes-main" aria-label="Note">
          {sel ? (
            <Editor key={sel} slug={slug} id={sel} focus={picked} onSaved={refresh} onDeleted={() => (setSel(null), refresh())} />
          ) : (
            notes && (
              <EmptyState
                icon={<NotebookPen />}
                title="No notes yet"
                body="Notes hold your thoughts, ideas and decisions for this workspace. Ctrl+Alt+N jots a quick note into Inbox from anywhere."
              />
            )
          )}
        </section>
      </div>
    </div>
  );
}
