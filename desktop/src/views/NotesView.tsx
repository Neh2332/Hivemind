import { PageHeader } from "@/components/shell/PageHeader";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Eye, Inbox, NotebookPen, Pencil, Plus, Search, Sparkles, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Markdown } from "@/components/Markdown";
import { api, ws } from "@/lib/api";
import { emit } from "@/lib/bus";
import { confirm } from "@/lib/dialogs";
import { timeAgo } from "@/lib/format";
import { keysFor } from "@/lib/queries";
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

function Editor({ slug, id, onSaved, onDeleted }: { slug: string; id: string; onSaved: () => void; onDeleted: () => void }) {
  const base = `${ws(slug)}/notes`;
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [state, setState] = useState<"saved" | "dirty" | "saving" | "error">("saved");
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

  if (!loaded) return <div className="empty"><div className="spinner" /></div>;

  const status = state === "saving" ? "Saving…" : state === "dirty" ? "Unsaved" : state === "error" ? "Not saved" : savedAt ? `Saved ${timeAgo(savedAt)}` : "Saved";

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
        <span className={`note-status ${state}`}>{status}</span>
        <div className="seg">
          <button className={mode === "edit" ? "active" : ""} onClick={() => setMode("edit")} title="Edit">
            <Pencil size={13} /> Edit
          </button>
          <button className={mode === "preview" ? "active" : ""} onClick={() => setMode("preview")} title="Preview the Markdown">
            <Eye size={13} /> Preview
          </button>
        </div>
        <button
          className="btn sm"
          title="Type this note into Claude's prompt (you press Enter)"
          onClick={() => emit("terminal:send", { text: `Notes: ${title}\n\n${body}`.trim() })}
          disabled={!body.trim()}
        >
          <Sparkles size={13} /> Send to Claude
        </button>
        <button className="btn ghost icon sm" title="Copy note" onClick={() => void navigator.clipboard.writeText(body).then(() => toast("info", "Copied", undefined, 1500))}>
          <Copy size={13} />
        </button>
        <button
          className="btn ghost icon sm"
          title="Delete note"
          onClick={async () => {
            if (!(await confirm({ title: `Delete "${title || "Untitled"}"?`, body: "It moves to .hivemind/notes/.trash, so you can still get it back from there.", confirmLabel: "Delete", tone: "danger" }))) return;
            if (timer.current) clearTimeout(timer.current);
            timer.current = null;
            await run(() => api().del(`${base}/${id}`), { invalidate: keysFor(slug, "notes") });
            onDeleted();
          }}
        >
          <Trash2 size={13} />
        </button>
      </div>
      {mode === "edit" ? (
        <textarea
          className="note-body"
          value={body}
          autoFocus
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
      ) : (
        <div className="note-preview">{body.trim() ? <Markdown text={body} /> : <span className="muted">Nothing written yet.</span>}</div>
      )}
    </div>
  );
}

export function NotesView() {
  const slug = useApp((s) => s.slug)!;
  const qc = useQueryClient();
  const base = `${ws(slug)}/notes`;
  const { data: notes, isLoading } = useQuery({ queryKey: ["notes", slug], queryFn: () => api().get<NoteMeta[]>(base) });
  const [sel, setSel] = useState<string | null>(() => recall(slug));
  const [q, setQ] = useState("");

  useEffect(() => {
    if (!notes) return;
    if (!sel || !notes.some((n) => n.id === sel)) setSel(notes[0]?.id ?? null);
  }, [notes, sel]);
  useEffect(() => remember(slug, sel), [slug, sel]);

  const refresh = useCallback(() => void qc.invalidateQueries({ queryKey: ["notes", slug] }), [qc, slug]);

  const create = async () => {
    const n = await run(() => api().post<NoteMeta>(base, { title: "Untitled", body: "" }), { quiet: true, invalidate: keysFor(slug, "notes") });
    if (n) {
      setSel(n.id);
      refresh();
    }
  };

  const sorted = [...(notes ?? [])].sort((a, b) => (a.id === "inbox" ? -1 : b.id === "inbox" ? 1 : b.updated - a.updated));
  const shown = sorted.filter((n) => !q || `${n.title} ${n.preview}`.toLowerCase().includes(q.toLowerCase()));

  return (
    <div className="view">
      <PageHeader
        title="Notepad"
        actions={
          <>
            <span className="muted">Private notes for this workspace. Claude only sees what you send it.</span>
            <div className="grow" />
            <button className="btn primary" onClick={() => void create()}>
              <Plus size={14} /> New note
            </button>
          </>
        }
      />
      <div className="notes">
        <aside className="notes-list">
          <div className="row notes-search">
            <Search size={13} />
            <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search notes" />
          </div>
          {isLoading && <div className="spinner" style={{ margin: 12 }} />}
          {shown.map((n) => (
            <div key={n.id} className={`note-item ${sel === n.id ? "active" : ""}`} onClick={() => setSel(n.id)}>
              {n.id === "inbox" ? <Inbox size={14} className="note-icon" /> : <NotebookPen size={14} className="note-icon" />}
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="truncate note-item-title">{n.title || "Untitled"}</div>
                <div className="truncate muted note-item-preview">{n.preview || "Empty"}</div>
              </div>
              <span className="muted note-item-time">{timeAgo(n.updated)}</span>
            </div>
          ))}
          {notes && notes.length === 0 && (
            <div className="empty" style={{ padding: 20 }}>
              <NotebookPen size={22} color="var(--accent)" />
              <span>No notes yet.</span>
              <button className="btn primary sm" onClick={() => void create()}>
                <Plus size={13} /> New note
              </button>
              <span className="hint">Tip: Ctrl+Alt+N jots a quick note into Inbox from anywhere.</span>
            </div>
          )}
        </aside>
        <section className="notes-main">
          {sel ? (
            <Editor key={sel} slug={slug} id={sel} onSaved={refresh} onDeleted={() => (setSel(null), refresh())} />
          ) : (
            <div className="empty">Pick a note or start a new one.</div>
          )}
        </section>
      </div>
    </div>
  );
}
