import { useEffect, useMemo, useRef, useState } from "react";
import { type DiffLine, DiffView, lineNo } from "@/components/DiffView";
import { emit } from "@/lib/bus";
import { type ChatItem, type PatchHunk, isChange, rejectHunk, toUnifiedDiff, useChatReview } from "@/lib/chat";
import { confirm, prompt } from "@/lib/dialogs";
import { errorText, toast } from "@/lib/toast";

export interface Reveal {
  id: string;
  seq: number;
}

interface Props {
  sid: string;
  items: ChatItem[];
  busy: boolean;
  open: boolean;
  onToggle: () => void;
  reveal: Reveal | null;
}

const BUSY_WARNING = "Claude is still working, so undoing now may clash with its next edit.";
const CONFIRM_BODY = "The file goes back to how it was before this edit. Undo later changes to this file first.";

const baseName = (path: string) => path.split(/[\\/]/).pop() || path;

function groupByFile(items: ChatItem[]): { path: string; edits: ChatItem[] }[] {
  const groups = new Map<string, ChatItem[]>();
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (!isChange(it)) continue;
    const path = it.tool!.path || it.tool!.detail;
    const list = groups.get(path);
    if (list) list.push(it);
    else groups.set(path, [it]);
  }
  return [...groups].map(([path, edits]) => ({ path, edits }));
}

export function ChatChanges({ sid, items, busy, open, onToggle, reveal }: Props) {
  const marks = useChatReview((s) => s.marks);
  const mark = useChatReview((s) => s.mark);
  const [running, setRunning] = useState<Record<string, boolean>>({});
  const guard = useRef(new Set<string>());
  const body = useRef<HTMLDivElement>(null);

  const groups = useMemo(() => groupByFile(items), [items]);
  const truncated = useMemo(() => groups.some((g) => g.edits.some((e) => e.truncated)), [groups]);

  useEffect(() => {
    if (!reveal || !open) return;
    const el = Array.from(body.current?.querySelectorAll<HTMLElement>("[data-change]") ?? []).find((n) => n.dataset.change === reveal.id);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [reveal, open]);

  if (!groups.length) return null;

  const reject = async (toolId: string, n: number, path: string) => {
    const key = `${toolId}:${n}`;
    if (guard.current.has(key)) return;
    guard.current.add(key);
    try {
      const yes = await confirm({
        title: `Undo this change in ${baseName(path)}?`,
        body: busy ? `${CONFIRM_BODY}\n\n${BUSY_WARNING}` : CONFIRM_BODY,
        confirmLabel: "Undo change",
        tone: "warning",
      });
      if (!yes) return;
      setRunning((r) => ({ ...r, [key]: true }));
      try {
        const res = await rejectHunk(sid, toolId, n);
        mark(key, "undone");
        toast("success", `Undid the change in ${res.path}.`, undefined, undefined, {
          label: "Tell Claude",
          run: () => emit("composer:insert", { text: `I undid your change in ${res.path} around line ${res.line}. ` }),
        });
      } catch (e) {
        toast("error", "Couldn't undo that change", errorText(e));
      } finally {
        setRunning((r) => ({ ...r, [key]: false }));
      }
    } finally {
      guard.current.delete(key);
    }
  };

  const comment = async (path: string, l: DiffLine) => {
    const line = lineNo(l);
    if (line === undefined) return;
    const text = await prompt({ title: `Comment on line ${line}`, confirmLabel: "Add comment", input: { label: "Comment", multiline: true } });
    if (!text) return;
    emit("composer:insert", { text: `In ${path} around line ${line} (\`${Array.from(l.text).slice(0, 120).join("")}\`): ${text}` });
    emit("terminal:view", { view: "chat" });
  };

  const hunkView = (toolId: string, path: string, h: PatchHunk, n: number) => {
    const key = `${toolId}:${n}`;
    const m = marks[key];
    const busyNow = !!running[key];
    return (
      <div key={n} className="chat-change-hunk">
        <DiffView diff={toUnifiedDiff(path, [h])} onComment={(l) => void comment(path, l)} />
        <div className="chat-change-actions">
          {m && <span className="chat-change-mark">{m === "accepted" ? "✓ accepted" : "↩ undone"}</span>}
          {!m && (
            <button type="button" className="btn sm" onClick={() => mark(key, "accepted")}>
              Accept
            </button>
          )}
          {m !== "undone" && (
            <button type="button" className="btn sm danger" disabled={busyNow} onClick={() => void reject(toolId, n, path)}>
              {busyNow ? "Undoing…" : "Reject"}
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <section className="chat-changes" aria-label="Changes">
      <button type="button" className="chat-changes-head" aria-expanded={open} onClick={onToggle}>
        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
        <span>{`Changes loaded in this chat (${groups.length} ${groups.length === 1 ? "file" : "files"})`}</span>
      </button>
      {open && (
        <div className="chat-changes-body" ref={body}>
          {truncated && <div className="chat-trunc">Some changes are not shown.</div>}
          {groups.map((g) => (
            <div key={g.path} className="chat-change-file">
              <div className="chat-change-path truncate" title={g.path}>
                {g.path}
              </div>
              {g.edits.map((e) => (
                <div key={e.id} className="chat-change-edit" data-change={e.id}>
                  {e.tool!.created ? <div className="chat-change-new">New file</div> : e.tool!.hunks.map((h, n) => hunkView(e.id, e.tool!.path, h, n))}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
