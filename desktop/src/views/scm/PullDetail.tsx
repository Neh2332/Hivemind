import { useQuery } from "@tanstack/react-query";
import { Check, CircleDot, ExternalLink, GitMerge, GitPullRequest, MessageSquare, MoreHorizontal, Pencil, Send, Sparkles, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Markdown } from "@/components/Markdown";
import { Menu } from "@/components/Menu";
import { Modal } from "@/components/Modal";
import { api } from "@/lib/api";
import { emit } from "@/lib/bus";
import { confirm, prompt } from "@/lib/dialogs";
import { timeAgo } from "@/lib/format";
import { openExternal } from "@/lib/open";
import { ghAct, ghBase, type PullDetail as Pull, usePull } from "@/lib/scm";
import { keysFor } from "@/lib/queries";
import { run } from "@/lib/toast";
import { FileDiffBrowser, splitUnifiedDiff } from "./FileDiffBrowser";

export function PrState({ p }: { p: { state: string; draft: boolean } }) {
  if (p.state === "merged") return <span className="badge" style={{ background: "rgba(163, 113, 247, 0.16)", color: "#a371f7" }}><GitMerge size={11} /> merged</span>;
  if (p.state === "closed") return <span className="badge danger"><X size={11} /> closed</span>;
  if (p.draft) return <span className="badge"><CircleDot size={11} /> draft</span>;
  return <span className="badge success"><GitPullRequest size={11} /> open</span>;
}

export function Checks({ c }: { c: Pull["checks"] }) {
  if (!c.total) return null;
  const tone = c.failed ? "danger" : c.pending ? "warning" : "success";
  return (
    <span className={`badge ${tone}`} title={`${c.passed} passed, ${c.failed} failed, ${c.pending} pending`}>
      checks {c.passed}/{c.total}
      {c.failed ? ` · ${c.failed} failed` : c.pending ? " · running" : ""}
    </span>
  );
}

function MergeDialog({ slug, p, onClose, onDone }: { slug: string; p: Pull; onClose: () => void; onDone: () => void }) {
  const [method, setMethod] = useState<"merge" | "squash" | "rebase">("squash");
  const [del, setDel] = useState(true);
  const [busy, setBusy] = useState(false);
  const blocked = p.mergeable === "conflicting";
  return (
    <Modal
      title={`Merge #${p.number} into ${p.base}`}
      onClose={onClose}
      width={520}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={busy || blocked}
            onClick={async () => {
              setBusy(true);
              await ghAct(slug, `/pulls/${p.number}/merge`, { method, delete_branch: del });
              setBusy(false);
              onDone();
              onClose();
            }}
          >
            <GitMerge size={14} /> {busy ? "Merging…" : { merge: "Create merge commit", squash: "Squash and merge", rebase: "Rebase and merge" }[method]}
          </button>
        </>
      }
    >
      {blocked && <div className="badge danger">This branch has conflicts with {p.base}. Resolve them first.</div>}
      {(["squash", "merge", "rebase"] as const).map((m) => (
        <label key={m} className="row" style={{ cursor: "pointer", alignItems: "flex-start" }}>
          <input type="radio" checked={method === m} onChange={() => setMethod(m)} style={{ marginTop: 3 }} />
          <div>
            <b>{{ squash: "Squash and merge", merge: "Create a merge commit", rebase: "Rebase and merge" }[m]}</b>
            <div className="hint">
              {{
                squash: "All commits become one commit on the base branch.",
                merge: "Keeps every commit and adds a merge commit.",
                rebase: "Replays the commits onto the base branch without a merge commit.",
              }[m]}
            </div>
          </div>
        </label>
      ))}
      <label className="row muted" style={{ cursor: "pointer" }}>
        <input type="checkbox" checked={del} onChange={(e) => setDel(e.target.checked)} /> Delete the {p.head} branch afterwards
      </label>
    </Modal>
  );
}

function EditDialog({ slug, p, onClose }: { slug: string; p: Pull; onClose: () => void }) {
  const [title, setTitle] = useState(p.title);
  const [body, setBody] = useState(p.body);
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title={`Edit #${p.number}`}
      onClose={onClose}
      width={680}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={busy || !title.trim()}
            onClick={async () => {
              setBusy(true);
              await run(() => api().patch(`${ghBase(slug)}/pulls/${p.number}`, { title, body }), { invalidate: keysFor(slug, "gh-pull", "gh-pulls") });
              setBusy(false);
              onClose();
            }}
          >
            Save
          </button>
        </>
      }
    >
      <div className="field">
        <label>Title</label>
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div className="field">
        <label>Description</label>
        <textarea className="textarea" style={{ minHeight: 240 }} value={body} onChange={(e) => setBody(e.target.value)} />
      </div>
    </Modal>
  );
}

export function PullDetail({ slug, number, onChanged }: { slug: string; number: number; onChanged: () => void }) {
  const { data: p, refetch } = usePull(slug, number);
  const [tab, setTab] = useState<"conversation" | "files" | "commits">("conversation");
  const [comment, setComment] = useState("");
  const [merging, setMerging] = useState(false);
  const [editing, setEditing] = useState(false);
  const { data: diff } = useQuery({
    queryKey: ["gh-pull-diff", slug, number],
    queryFn: () => api().get<{ diff: string }>(`${ghBase(slug)}/pulls/${number}/diff`),
    enabled: tab === "files",
  });
  const byFile = useMemo(() => splitUnifiedDiff(diff?.diff ?? ""), [diff]);

  if (!p) return <div className="empty"><div className="spinner" /></div>;

  const done = () => {
    void refetch();
    onChanged();
  };
  const act = async (path: string, body: unknown = {}) => {
    await ghAct(slug, path, body);
    done();
  };
  const review = async (event: "approve" | "request_changes" | "comment") => {
    let body = "";
    if (event !== "approve") {
      const text = await prompt({
        title: event === "request_changes" ? `Request changes on #${p.number}` : `Comment on #${p.number}`,
        confirmLabel: event === "request_changes" ? "Request changes" : "Comment",
        input: { label: "Your review", multiline: true },
      });
      if (!text) return;
      body = text;
    } else if (!(await confirm({ title: `Approve #${p.number}?`, confirmLabel: "Approve" }))) return;
    await act(`/pulls/${p.number}/review`, { event, body });
  };

  const timeline = [
    ...p.comments.map((c) => ({ ...c, kind: "comment" as const, state: "" })),
    ...p.reviews.filter((r) => r.body || r.state !== "commented").map((r) => ({ ...r, kind: "review" as const })),
  ].sort((a, b) => a.created.localeCompare(b.created));
  const open = p.state === "open";

  return (
    <>
      <div className="toolbar" style={{ alignItems: "flex-start" }}>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <b style={{ fontSize: 15 }} className="selectable">
              {p.title}
            </b>
            <span className="muted">#{p.number}</span>
          </div>
          <div className="row" style={{ gap: 6, marginTop: 6, flexWrap: "wrap", fontSize: 12 }}>
            <PrState p={p} />
            <span className="muted">
              <b>@{p.author}</b> wants to merge <code>{p.head}</code> into <code>{p.base}</code> · {timeAgo(p.updated)}
            </span>
            <Checks c={p.checks} />
            {p.review_decision && <span className={`badge ${p.review_decision === "approved" ? "success" : p.review_decision === "changes_requested" ? "danger" : "warning"}`}>{p.review_decision.replace(/_/g, " ")}</span>}
            {p.mergeable === "conflicting" && <span className="badge danger">conflicts</span>}
            <span className="muted">
              <span style={{ color: "var(--success)" }}>+{p.additions}</span> <span style={{ color: "var(--danger)" }}>-{p.deletions}</span> in {p.changed_files} files
            </span>
          </div>
        </div>
        {open && (
          <button className="btn primary" onClick={() => setMerging(true)} disabled={p.draft} title={p.draft ? "Mark it ready for review first" : "Merge this pull request"}>
            <GitMerge size={14} /> Merge
          </button>
        )}
        {open && (
          <button className="btn success" onClick={() => void review("approve")}>
            <Check size={14} /> Approve
          </button>
        )}
        <Menu
          trigger={<MoreHorizontal size={15} />}
          items={[
            { label: "Request changes…", hidden: !open, onClick: () => void review("request_changes") },
            { label: "Comment as a review…", hidden: !open, onClick: () => void review("comment") },
            { label: "Mark ready for review", hidden: !p.draft || !open, onClick: () => void act(`/pulls/${p.number}/state/ready`) },
            { label: "Edit title and description", icon: <Pencil size={13} />, onClick: () => setEditing(true) },
            { divider: true, label: "" },
            {
              label: "Check out locally",
              onClick: async () => {
                if (await confirm({ title: `Check out #${p.number}?`, body: `Switches your workspace to ${p.head}.`, confirmLabel: "Check out" })) await act(`/pulls/${p.number}/state/checkout`);
              },
            },
            {
              label: "Ask Claude to review it",
              icon: <Sparkles size={13} />,
              onClick: () => emit("terminal:send", { text: `Review GitHub pull request #${p.number} (${p.title}). Use gh pr diff ${p.number} and gh pr view ${p.number}; list problems by severity.`, submit: true }),
            },
            { label: "Open on GitHub", icon: <ExternalLink size={13} />, onClick: () => void openExternal(p.url) },
            { divider: true, label: "" },
            {
              label: "Close pull request",
              danger: true,
              hidden: !open,
              onClick: async () => {
                if (await confirm({ title: `Close #${p.number} without merging?`, confirmLabel: "Close", tone: "danger" })) await act(`/pulls/${p.number}/state/close`);
              },
            },
            { label: "Reopen", hidden: p.state !== "closed", onClick: () => void act(`/pulls/${p.number}/state/reopen`) },
          ]}
        />
      </div>
      <div className="scm-tabs">
        <button className={tab === "conversation" ? "active" : ""} onClick={() => setTab("conversation")}>
          Conversation <span className="badge">{timeline.length}</span>
        </button>
        <button className={tab === "files" ? "active" : ""} onClick={() => setTab("files")}>
          Files <span className="badge">{p.files.length}</span>
        </button>
        <button className={tab === "commits" ? "active" : ""} onClick={() => setTab("commits")}>
          Commits <span className="badge">{p.commits.length}</span>
        </button>
      </div>
      {tab === "conversation" && (
        <div style={{ flex: 1, overflow: "auto", padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="card" style={{ padding: 14 }}>
            {p.body.trim() ? <Markdown text={p.body} /> : <span className="muted">No description.</span>}
          </div>
          {timeline.map((t, i) => (
            <div key={i} className="card" style={{ padding: "10px 14px", borderLeft: t.kind === "review" ? `3px solid ${t.state === "approved" ? "var(--success)" : t.state === "changes_requested" ? "var(--danger)" : "var(--info)"}` : undefined }}>
              <div className="row muted" style={{ fontSize: 12, marginBottom: 6 }}>
                <MessageSquare size={12} /> <b style={{ color: "var(--text)" }}>@{t.author}</b>
                {t.kind === "review" && <span className="badge">{t.state.replace(/_/g, " ")}</span>}
                <span className="grow" />
                {timeAgo(t.created)}
              </div>
              {t.body ? <Markdown text={t.body} /> : <span className="muted">No comment.</span>}
            </div>
          ))}
          <div className="card" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
            <textarea
              className="textarea"
              placeholder="Leave a comment (Markdown works, Ctrl+Enter to post)"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              onKeyDown={async (e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && comment.trim()) {
                  await act(`/pulls/${p.number}/comment`, { body: comment });
                  setComment("");
                }
              }}
            />
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button
                className="btn primary"
                disabled={!comment.trim()}
                onClick={async () => {
                  await act(`/pulls/${p.number}/comment`, { body: comment });
                  setComment("");
                }}
              >
                <Send size={13} /> Comment
              </button>
            </div>
          </div>
        </div>
      )}
      {tab === "files" &&
        (diff ? (
          <FileDiffBrowser files={p.files} queryKey={["gh-pull-file", slug, number, diff.diff.length]} load={async (path) => byFile.get(path) ?? ""} empty="No files changed." />
        ) : (
          <div className="empty"><div className="spinner" /></div>
        ))}
      {tab === "commits" && (
        <div style={{ flex: 1, overflow: "auto" }}>
          {p.commits.map((c) => (
            <div key={c.sha} className="commit-row">
              <span className="commit-dot" />
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="truncate">{c.subject}</div>
                <div className="muted" style={{ fontSize: 11 }}>
                  <span className="mono">{c.sha.slice(0, 7)}</span> · {c.author} · {timeAgo(c.date)}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      {merging && <MergeDialog slug={slug} p={p} onClose={() => setMerging(false)} onDone={done} />}
      {editing && (
        <EditDialog
          slug={slug}
          p={p}
          onClose={() => {
            setEditing(false);
            done();
          }}
        />
      )}
    </>
  );
}
