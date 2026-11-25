import { FolderOpen } from "lucide-react";
import { type ComponentType, useState } from "react";
import { api, ws } from "@/lib/api";
import { emit } from "@/lib/bus";
import { inTauri } from "@/lib/connection";
import type { NamedDialog } from "@/lib/dialogs";
import { useQuery } from "@tanstack/react-query";
import { shortcuts } from "@/lib/shortcuts";
import { keysFor, taskKeys } from "@/lib/queries";
import { errorText, run, toast } from "@/lib/toast";
import { createBead } from "@/lib/toolkit";
import type { TaskSummary, Workspace } from "@/lib/types";
import { useApp } from "@/store";
import { ConnectClaudeDialog } from "./ConnectClaude";
import { AskDialog } from "@/views/gelato/AskDialog";
import { Modal } from "./Modal";

type DialogProps = { onClose: () => void };

function ShortcutsDialog({ onClose }: DialogProps) {
  const seen = new Set<string>();
  const rows = shortcuts().filter((s) => (seen.has(s.label) ? false : (seen.add(s.label), true)));
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose} width={520}>
      <table className="table">
        <tbody>
          {rows.map((s) => (
            <tr key={s.keys}>
              <td>{s.label}</td>
              <td style={{ textAlign: "right" }}>
                <kbd>{s.keys}</kbd>
              </td>
            </tr>
          ))}
          <tr>
            <td>Inside the Claude terminal</td>
            <td style={{ textAlign: "right" }} className="muted">
              every other key goes to Claude
            </td>
          </tr>
        </tbody>
      </table>
    </Modal>
  );
}

function NewWorkspaceDialog({ onClose }: DialogProps) {
  const openWorkspace = useApp((s) => s.openWorkspace);
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);

  const browse = async () => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ directory: true, multiple: false, title: "Choose a folder for the workspace" });
    if (typeof picked === "string") {
      setFolder(picked);
      if (!name) setName(picked.split(/[\\/]/).filter(Boolean).pop() ?? "");
    }
  };

  const create = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      const w = await api().post<Workspace>("/api/workspaces", { name: name.trim(), folder: folder.trim() || null });
      toast("success", `Created ${w.name}`, w.warnings?.join("\n") || undefined);
      openWorkspace(w.slug);
      onClose();
    } catch (e) {
      toast("error", "Couldn't create the workspace", errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="New workspace"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => void create()} disabled={!name.trim() || busy}>
            {busy ? "Creating…" : "Create workspace"}
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="ws-name">Name</label>
        <input id="ws-name" className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="My app" onKeyDown={(e) => e.key === "Enter" && void create()} />
      </div>
      <div className="field">
        <label htmlFor="ws-folder">Folder</label>
        <div className="row">
          <input id="ws-folder" className="input" aria-describedby="ws-folder-hint" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="Leave empty to use your Hivemind folder" />
          {inTauri() && (
            <button className="btn" onClick={() => void browse()}>
              <FolderOpen size={14} /> Browse
            </button>
          )}
        </div>
        <span className="hint" id="ws-folder-hint">Pick an existing project to add Hivemind to it. Hivemind keeps its files out of your git.</span>
      </div>
    </Modal>
  );
}

function NewTaskDialog({ onClose }: DialogProps) {
  const slug = useApp((s) => s.slug);
  const showTask = useApp((s) => s.showTask);
  const setView = useApp((s) => s.setView);
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<"dev" | "quick">("dev");
  const [assignee, setAssignee] = useState("");
  const [goal, setGoal] = useState("");
  const [criteria, setCriteria] = useState("");
  const [busy, setBusy] = useState(false);
  const { data: team } = useQuery({
    queryKey: ["team", slug],
    queryFn: () => api().get<{ team: { agents: { id: string; name: string }[] } }>(`${ws(slug!)}/team`),
    enabled: !!slug,
  });

  const create = async (askClaude: boolean) => {
    if (!slug || !title.trim()) return;
    setBusy(true);
    const t = await run(() => api().post<TaskSummary>(`${ws(slug)}/tasks`, { title: title.trim(), kind, assignee, goal, criteria }), {
      quiet: true,
      failed: "Couldn't create the task",
      invalidate: taskKeys(slug),
    });
    setBusy(false);
    if (!t) return;
    toast("success", `Created task #${t.id}`, t.title);
    if (askClaude) emit("terminal:send", { text: `Work on Hivemind task #${t.id}: ${t.title}`, submit: true });
    setView("board");
    showTask(t.id);
    onClose();
  };

  return (
    <Modal
      title="New task"
      onClose={onClose}
      width={600}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn" onClick={() => void create(false)} disabled={!title.trim() || busy}>
            Create
          </button>
          <button className="btn primary" onClick={() => void create(true)} disabled={!title.trim() || busy} title="Create the task and ask the manager to start it">
            Create and hand to Claude
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="task-title">Title</label>
        <input id="task-title" className="input" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add dark mode to the settings page" />
      </div>
      <div className="row" style={{ gap: 12 }}>
        <div className="field grow">
          <label htmlFor="task-kind">Kind</label>
          <select id="task-kind" className="select" value={kind} onChange={(e) => setKind(e.target.value as "dev" | "quick")}>
            <option value="dev">Dev: needs a reviewed plan before coding</option>
            <option value="quick">Quick: questions, docs, small fixes</option>
          </select>
        </div>
        <div className="field grow">
          <label htmlFor="task-assignee">Assign to</label>
          <select id="task-assignee" className="select" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
            <option value="">Let the manager decide</option>
            <option value="intern">Intern (Haiku)</option>
            <option value="ask">Ask (Sonnet, read-only)</option>
            {team?.team?.agents?.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor="task-goal">Goal</label>
        <textarea id="task-goal" className="textarea" value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="What should be true when this is done, and why" />
      </div>
      <div className="field">
        <label htmlFor="task-criteria">Acceptance criteria</label>
        <textarea id="task-criteria" className="textarea" value={criteria} onChange={(e) => setCriteria(e.target.value)} placeholder={"- The toggle is on the settings page\n- The choice survives a restart"} />
      </div>
    </Modal>
  );
}

function QuickNoteDialog({ onClose }: DialogProps) {
  const slug = useApp((s) => s.slug);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!slug || !text.trim()) return;
    setBusy(true);
    const res = await run(() => api().post(`${ws(slug)}/notes/capture`, { text }), { success: "Saved to Inbox", failed: "Couldn't save the note", invalidate: keysFor(slug, "notes") });
    setBusy(false);
    if (res) onClose();
  };
  return (
    <Modal
      title="Quick note"
      onClose={onClose}
      width={520}
      footer={
        <>
          <span className="hint" style={{ marginRight: "auto" }}>
            Goes to Inbox in the Notepad with the time. Ctrl+Enter saves.
          </span>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !text.trim()} onClick={() => void save()}>
            Save
          </button>
        </>
      }
    >
      <textarea
        className="textarea"
        aria-label="Note"
        autoFocus
        style={{ minHeight: 120 }}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && void save()}
        placeholder="An idea, a thing to check later, a decision…"
      />
    </Modal>
  );
}

const BEAD_TYPES = ["task", "feature", "bug", "story", "epic", "chore"];

function NewBeadDialog({ onClose }: DialogProps) {
  const slug = useApp((s) => s.slug);
  const [title, setTitle] = useState("");
  const [type, setType] = useState("task");
  const [priority, setPriority] = useState(2);
  const [description, setDescription] = useState("");
  const [blockedBy, setBlockedBy] = useState("");
  const [busy, setBusy] = useState(false);
  const ok = !!title.trim() && title.trim().length <= 200;

  const create = async () => {
    if (!slug || !ok) return;
    setBusy(true);
    const res = await createBead(slug, {
      title: title.trim(),
      type,
      priority,
      description: description.trim(),
      blocked_by: blockedBy.split(/[\s,]+/).filter(Boolean),
    });
    setBusy(false);
    if (res) onClose();
  };

  return (
    <Modal
      title="New Beads task"
      onClose={onClose}
      width={560}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => void create()} disabled={!ok || busy}>
            Create
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="bead-title">Title</label>
        <input id="bead-title" className="input" autoFocus maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Validate the email field" />
      </div>
      <div className="row" style={{ gap: 12 }}>
        <div className="field grow">
          <label htmlFor="bead-type">Type</label>
          <select id="bead-type" className="select" value={type} onChange={(e) => setType(e.target.value)}>
            {BEAD_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </div>
        <div className="field grow">
          <label htmlFor="bead-priority">Priority</label>
          <select id="bead-priority" className="select" value={priority} onChange={(e) => setPriority(Number(e.target.value))}>
            {[0, 1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                P{n}
                {n === 0 ? " (highest)" : n === 4 ? " (lowest)" : ""}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor="bead-description">Description</label>
        <textarea id="bead-description" className="textarea" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What done looks like" />
      </div>
      <div className="field">
        <label htmlFor="bead-blocked">Blocked by</label>
        <input id="bead-blocked" className="input" value={blockedBy} onChange={(e) => setBlockedBy(e.target.value)} placeholder="bd-a1b2, bd-c3d4" />
        <span className="hint">Issue ids that must be closed first, separated by commas or spaces.</span>
      </div>
    </Modal>
  );
}

export const NAMED_DIALOGS: Record<NamedDialog, ComponentType<DialogProps>> = {
  shortcuts: ShortcutsDialog,
  "new-workspace": NewWorkspaceDialog,
  "new-task": NewTaskDialog,
  "connect-claude": ConnectClaudeDialog,
  "quick-note": QuickNoteDialog,
  "new-bead": NewBeadDialog,
  "gelato-ask": AskDialog,
};
