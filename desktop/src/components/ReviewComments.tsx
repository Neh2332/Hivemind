import { MessageSquare, Send } from "lucide-react";
import { useId, useState } from "react";
import { confirm } from "@/lib/dialogs";
import { timeAgo } from "@/lib/format";
import {
  allowedEvents,
  confirmApprove,
  deleteComment,
  location,
  planStage,
  postComment,
  setResolved,
  submitReview,
  type Target,
  threads,
  useComments,
  who,
} from "@/lib/reviews";
import type { ReviewComment, ReviewEvent, TaskSummary } from "@/lib/types";
import { Markdown } from "./Markdown";
import { Modal } from "./Modal";
import "./ReviewComments.css";

export interface BoxAction {
  label: string;
  primary?: boolean;
  run: (text: string) => Promise<boolean>;
}

export function CommentBox({
  label,
  actions,
  onCancel,
  initial = "",
  onChange,
  autoFocus = true,
}: {
  label: string;
  actions: BoxAction[];
  onCancel?: () => void;
  initial?: string;
  onChange?: (text: string) => void;
  autoFocus?: boolean;
}) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const blank = !text.trim();
  const primary = actions.find((a) => a.primary);
  const go = async (a: BoxAction) => {
    if (blank || busy) return;
    setBusy(true);
    const ok = await a.run(text.trim());
    setBusy(false);
    if (ok) {
      setText("");
      onChange?.("");
    }
  };
  return (
    <div className="comment-box">
      <label htmlFor={id} className="comment-box-label">
        {label}
      </label>
      <textarea
        id={id}
        className="textarea"
        placeholder="Leave a comment (Markdown works, Ctrl+Enter to post)"
        autoFocus={autoFocus}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onChange?.(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && onCancel) {
            e.stopPropagation();
            onCancel();
          } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && primary) {
            e.preventDefault();
            void go(primary);
          }
        }}
      />
      <div className="comment-box-actions">
        {onCancel && (
          <button className="btn sm" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        )}
        {actions.map((a) => (
          <button key={a.label} className={`btn sm ${a.primary ? "primary" : ""}`} disabled={blank || busy} onClick={() => void go(a)}>
            {a.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function CommentItem({ c, root }: { c: ReviewComment; root?: boolean }) {
  return (
    <div className={`comment${root ? "" : " reply"}`}>
      <div className="comment-head">
        <b>{who(c.author)}</b>
        <span className="muted">{timeAgo(c.ts)}</span>
        {root && c.state === "pending" && <span className="badge warning">○ Pending</span>}
        {root && c.state === "resolved" && <span className="badge success">✓ Resolved</span>}
        {root && c.outdated && <span className="badge danger">! Outdated</span>}
      </div>
      <Markdown text={c.body} />
    </div>
  );
}

export function Thread({
  slug,
  tid,
  root,
  replies,
  showLocation = false,
  showTarget = false,
  onOpen,
}: {
  slug: string;
  tid: number;
  root: ReviewComment;
  replies: ReviewComment[];
  showLocation?: boolean;
  showTarget?: boolean;
  onOpen?: (c: ReviewComment) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [replying, setReplying] = useState(false);
  const resolved = root.state === "resolved";
  const pending = root.state === "pending";
  const id = `comment-${root.id}`;
  const isLine = root.target === "code" && !!root.path && root.line !== null;
  const about = isLine ? `comment on ${root.path} ${root.side === "old" ? "removed " : ""}line ${root.line}` : root.target === "plan" ? "comment on the plan" : "general comment";
  if (resolved && !expanded)
    return (
      <div id={id} className="thread collapsed">
        <span className="truncate grow">✓ Resolved: {root.body.slice(0, 80)}</span>
        <button className="btn ghost sm" aria-label={`Show ${about}`} onClick={() => setExpanded(true)}>
          Show
        </button>
      </div>
    );
  const remove = async () => {
    if (await confirm({ title: "Delete this pending comment?", confirmLabel: "Delete", tone: "danger" })) await deleteComment(slug, tid, root.id);
  };
  return (
    <div id={id} className={`thread ${root.state}${root.outdated ? " outdated" : ""}`}>
      {showLocation && (
        <div className="thread-loc">
          {showTarget && <span className="badge">{root.target}</span>}
          {isLine && onOpen ? (
            <button className="thread-link mono" onClick={() => onOpen(root)}>
              {location(root)}
            </button>
          ) : (
            <span className="mono muted">{location(root)}</span>
          )}
          {root.line_text && <code className="thread-code">{root.line_text}</code>}
        </div>
      )}
      <CommentItem c={root} root />
      {replies.map((r) => (
        <CommentItem key={r.id} c={r} />
      ))}
      {replying && (
        <CommentBox
          label={`Reply to ${about}`}
          onCancel={() => setReplying(false)}
          actions={[
            {
              label: "Reply",
              primary: true,
              run: async (body) => {
                const ok = await postComment(slug, tid, { body, in_reply_to: root.id });
                if (ok) setReplying(false);
                return ok;
              },
            },
          ]}
        />
      )}
      <div className="thread-actions">
        {!pending && !replying && (
          <button className="btn sm" aria-label={`Reply to ${about}`} onClick={() => setReplying(true)}>
            Reply
          </button>
        )}
        {!pending && (
          <button className="btn sm" aria-label={`${resolved ? "Unresolve" : "Resolve"} ${about}`} onClick={() => void setResolved(slug, tid, root.id, !resolved)}>
            {resolved ? "Unresolve" : "Resolve"}
          </button>
        )}
        {pending && (
          <button className="btn sm danger" aria-label={`Delete ${about}`} onClick={() => void remove()}>
            Delete
          </button>
        )}
        {resolved && (
          <button className="btn ghost sm" aria-label={`Hide ${about}`} onClick={() => setExpanded(false)}>
            Hide
          </button>
        )}
      </div>
    </div>
  );
}

const EVENT_LABEL: Record<ReviewEvent, string> = { comment: "Comment", approve: "Approve", request_changes: "Request changes" };

export function FinishReview({ slug, t, target, branchMode, base }: { slug: string; t: TaskSummary; target: Target; branchMode: boolean; base?: string }) {
  const { data } = useComments(slug, t.id);
  const n = (data?.comments ?? []).filter((c) => c.state === "pending" && !c.in_reply_to && c.target === target).length;
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState("");
  const [event, setEvent] = useState<ReviewEvent>("comment");
  const [busy, setBusy] = useState(false);
  const allowed = allowedEvents(t, target);
  const chosen = allowed.includes(event) ? event : "comment";
  const blocked = busy || (chosen !== "approve" && !n && !summary.trim());

  const hint: Record<ReviewEvent, string> = {
    comment: "Post your comments without changing the status.",
    approve: target === "plan" ? "Approve the plan." : branchMode ? `Merge ${t.branch} and finish the task.` : "Approve and finish the task.",
    request_changes: target === "plan" ? "Send the plan back to planning." : "Send the task back to the manager.",
  };

  const reset = () => {
    setSummary("");
    setEvent("comment");
  };
  const send = (ev: ReviewEvent, override: boolean) => submitReview(slug, t.id, { event: ev, body: summary.trim(), target, override });

  const submit = async () => {
    if (chosen === "approve" && target === "code") {
      setOpen(false);
      const r = await confirmApprove(t, branchMode, base);
      if (r.ok && (await send("approve", r.override))) reset();
      return;
    }
    setBusy(true);
    const ok = await send(chosen, false);
    setBusy(false);
    if (ok) {
      setOpen(false);
      reset();
    }
  };

  return (
    <>
      <button className={`btn ${n ? "primary" : ""}`} onClick={() => setOpen(true)}>
        <MessageSquare size={14} /> Finish review{n ? ` (${n} pending)` : ""}
      </button>
      {open && (
        <Modal
          title={`Finish your review on #${t.id}`}
          onClose={() => setOpen(false)}
          width={520}
          footer={
            <>
              <button className="btn" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button className="btn primary" disabled={blocked} onClick={() => void submit()}>
                <Send size={14} /> Submit review
              </button>
            </>
          }
        >
          <div className="field">
            <label htmlFor="review-summary">Summary (optional)</label>
            <textarea id="review-summary" className="textarea" value={summary} onChange={(e) => setSummary(e.target.value)} />
          </div>
          <div className="hint">{n ? `${n} pending comment${n === 1 ? "" : "s"} will be posted.` : "No pending comments."}</div>
          {(["comment", "approve", "request_changes"] as const).map((ev) => {
            const off = !allowed.includes(ev);
            return (
              <label key={ev} className={`row review-event${off ? " off" : ""}`}>
                <input type="radio" name="review-event" checked={chosen === ev} disabled={off} onChange={() => setEvent(ev)} />
                <div>
                  <b>{EVENT_LABEL[ev]}</b>
                  <div className="hint">{off ? "Only while the task waits for your review." : hint[ev]}</div>
                </div>
              </label>
            );
          })}
        </Modal>
      )}
    </>
  );
}

const REVIEW_WORD: Record<ReviewEvent, string> = { approve: "✓ Approved", request_changes: "✗ Changes requested", comment: "• Commented" };

export function Conversation({ slug, t, target, onOpen }: { slug: string; t: TaskSummary; target: Target | "all"; onOpen?: (c: ReviewComment) => void }) {
  const { data } = useComments(slug, t.id);
  const all = target === "all";
  const keep = (x: { target: Target }) => all || x.target === target;
  const list = threads((data?.comments ?? []).filter(keep));
  const reviews = (data?.reviews ?? []).filter(keep);
  const general: Target = all ? (planStage(t) ? "plan" : "code") : target;
  const open = list.filter((x) => x.root.state === "posted").length;
  const resolved = list.filter((x) => x.root.state === "resolved").length;

  return (
    <div className="conversation">
      <div className="conversation-head">
        <span className="muted grow">
          {open} open · {resolved} resolved
        </span>
        {all && <FinishReview slug={slug} t={t} target={general} branchMode={!!t.branch} />}
      </div>
      {!list.length && !reviews.length && <div className="muted">No comments yet.</div>}
      {reviews.map((r) => (
        <div key={r.id} className={`card review-card ${r.event}`}>
          <div className="row muted review-card-head">
            <b className="review-word">{REVIEW_WORD[r.event]}</b>
            <span>by {who("user")}</span>
            {all && <span className="badge">{r.target}</span>}
            <span className="grow" />
            <span>
              {r.comments.length} comment{r.comments.length === 1 ? "" : "s"}
            </span>
            <span>{timeAgo(r.ts)}</span>
          </div>
          {r.body && <Markdown text={r.body} />}
        </div>
      ))}
      {list.map(({ root, replies }) => (
        <Thread key={root.id} slug={slug} tid={t.id} root={root} replies={replies} showLocation showTarget={all} onOpen={onOpen} />
      ))}
      <CommentBox
        label="New comment"
        autoFocus={false}
        actions={[{ label: "Comment", primary: true, run: (body) => postComment(slug, t.id, { target: general, body, pending: false }) }]}
      />
    </div>
  );
}
