import { ExternalLink, Eye, GitBranch, GitMerge, MessageSquare, MoreHorizontal, Pencil, RotateCcw, Send, Sparkles, SquareCheckBig } from "lucide-react";
import { useMemo, useState } from "react";
import { Markdown } from "@/components/Markdown";
import { MarkdownEditor } from "@/components/MarkdownEditor";
import { ChipsInput } from "@/components/ChipsInput";
import { Menu } from "@/components/Menu";
import { Modal } from "@/components/Modal";
import { api } from "@/lib/api";
import { emit } from "@/lib/bus";
import { confirm } from "@/lib/dialogs";
import { timeAgo } from "@/lib/format";
import { pullNow, pushNow, syncKind, useGitSync, useScmBusy } from "@/lib/gitsync";
import { openExternal } from "@/lib/open";
import { GH_KEYS, GIT_KEYS, keysFor, queryClient } from "@/lib/queries";
import { ghAct, ghBase, type PullDetail as PullDetailData, type PrWord, prPrimary, prWords, type Refs, useAccount, usePull, usePullChecks, usePullDiff, useRefs, useRepoMeta } from "@/lib/scm";
import { errorText, toast } from "@/lib/toast";
import type { ActionResult } from "@/lib/types";
import { FileDiffBrowser, splitUnifiedDiff } from "./FileDiffBrowser";
import "./pulls.css";

const REVIEWER_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}(\/[A-Za-z0-9._-]{1,100})?$/;

export const reviewerError = (v: string) => (REVIEWER_RE.test(v) ? null : `Not a GitHub user or team: '${v}'`);

export const labelError = (v: string) => (v.length > 50 || v.includes(",") || /[\x00-\x1f]/.test(v) ? `Labels can't contain commas or control characters: '${v}'` : null);

const commits = (n: number) => `${n} ${n === 1 ? "commit" : "commits"}`;

export function PrBadges({ words }: { words: PrWord[] }) {
  return (
    <span className="pr-badges">
      {words.map((w) => (
        <span key={w.word} className={`badge ${w.tone}`}>
          {`${w.symbol} ${w.word}`}
        </span>
      ))}
    </span>
  );
}

export function branchOptions(refs: Refs | undefined, first = ""): string[] {
  const prefixes = (refs?.remotes ?? []).map((r) => `${r.name}/`);
  const names = (refs?.branches ?? []).map((b) => {
    if (!b.remote) return b.name;
    const prefix = prefixes.find((x) => b.name.startsWith(x));
    return prefix ? b.name.slice(prefix.length) : b.name;
  });
  return [...new Set([first, ...names].filter((n) => n && n !== "HEAD"))];
}

async function ghPost(slug: string, path: string, method: "post" | "patch", body: unknown): Promise<string | null> {
  try {
    const res = await (method === "post" ? api().post<ActionResult | null>(`${ghBase(slug)}${path}`, body) : api().patch<ActionResult | null>(`${ghBase(slug)}${path}`, body));
    if (res?.message) toast("success", res.message);
    return null;
  } catch (e) {
    return errorText(e);
  } finally {
    for (const queryKey of keysFor(slug, ...new Set([...GH_KEYS, ...GIT_KEYS]))) void queryClient.invalidateQueries({ queryKey });
  }
}

type ReviewEvent = "comment" | "approve" | "request_changes";

const REVIEW_OPTIONS: { event: ReviewEvent; label: string; hint: string; own: boolean }[] = [
  { event: "comment", label: "Comment", hint: "Post your summary without approving.", own: false },
  { event: "approve", label: "Approve", hint: "Approve these changes.", own: true },
  { event: "request_changes", label: "Request changes", hint: "Ask for changes before merging.", own: true },
];

function ReviewDialog({ slug, p, me, onClose, onDone }: { slug: string; p: PullDetailData; me: string; onClose: () => void; onDone: () => void }) {
  const own = !!me && me === p.author;
  const [event, setEvent] = useState<ReviewEvent>("comment");
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const blocked = event !== "approve" && !summary.trim();
  const submit = async () => {
    if (busy || blocked) return;
    setBusy(true);
    setErr("");
    const e = await ghPost(slug, `/pulls/${p.number}/review`, "post", { event, body: summary.trim() });
    setBusy(false);
    if (e) setErr(e);
    else {
      onDone();
      onClose();
    }
  };
  return (
    <Modal
      title={`Review #${p.number}`}
      onClose={onClose}
      width={620}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || blocked} onClick={() => void submit()}>
            {busy ? "Submitting…" : "Submit review"}
          </button>
        </>
      }
    >
      <MarkdownEditor label="Summary" value={summary} onChange={setSummary} minHeight={140} autoFocus onSubmit={() => void submit()} placeholder="What did you find?" />
      {REVIEW_OPTIONS.map((o) => {
        const off = own && o.own;
        return (
          <label key={o.event} className={`opt-row ${off ? "off" : ""}`}>
            <input type="radio" name="review-event" checked={event === o.event} disabled={off} onChange={() => setEvent(o.event)} />
            <div>
              <b>{o.label}</b>
              <div className="hint">{o.hint}</div>
            </div>
          </label>
        );
      })}
      {own && <div className="hint">GitHub doesn't let you approve or request changes on your own pull request.</div>}
      {err && (
        <div className="dialog-error selectable" role="alert">
          {err}
        </div>
      )}
    </Modal>
  );
}

function EditDialog({ slug, p, onClose, onDone }: { slug: string; p: PullDetailData; onClose: () => void; onDone: () => void }) {
  const { data: account } = useAccount();
  const { data: refs } = useRefs(slug);
  const { data: meta } = useRepoMeta(slug);
  const [title, setTitle] = useState(p.title);
  const [base, setBase] = useState(p.base);
  const [body, setBody] = useState(p.body);
  const [reviewers, setReviewers] = useState(p.review_requests);
  const [labels, setLabels] = useState(p.labels);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const change = useMemo(() => {
    const out: Record<string, unknown> = {};
    if (title.trim() !== p.title) out.title = title.trim();
    if (body !== p.body) out.body = body;
    if (base !== p.base) out.base = base;
    const lists: [string, string[]][] = [
      ["add_reviewers", reviewers.filter((r) => !p.review_requests.includes(r))],
      ["remove_reviewers", p.review_requests.filter((r) => !reviewers.includes(r))],
      ["add_labels", labels.filter((l) => !p.labels.includes(l))],
      ["remove_labels", p.labels.filter((l) => !labels.includes(l))],
    ];
    for (const [key, list] of lists) if (list.length) out[key] = list;
    return out;
  }, [title, body, base, reviewers, labels, p]);
  const changed = Object.keys(change).length > 0;

  const save = async () => {
    setBusy(true);
    setErr("");
    const e = await ghPost(slug, `/pulls/${p.number}`, "patch", change);
    setBusy(false);
    if (e) setErr(e);
    else {
      onDone();
      onClose();
    }
  };

  return (
    <Modal
      title={`Edit #${p.number}`}
      onClose={onClose}
      width={700}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !changed || !title.trim()} onClick={() => void save()}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="pr-edit-title">Title</label>
        <input id="pr-edit-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="pr-edit-base">Base branch</label>
        <select id="pr-edit-base" className="select" value={base} onChange={(e) => setBase(e.target.value)}>
          {branchOptions(refs, p.base).map((b) => (
            <option key={b} value={b}>
              {b}
            </option>
          ))}
        </select>
      </div>
      <MarkdownEditor label="Description" value={body} onChange={setBody} minHeight={200} />
      <ChipsInput
        label="Reviewers"
        values={reviewers}
        onChange={setReviewers}
        suggestions={(meta?.assignable ?? []).filter((u) => u !== account?.user)}
        placeholder="Add a user or org/team"
        validate={reviewerError}
      />
      <ChipsInput
        label="Labels"
        values={labels}
        onChange={setLabels}
        suggestions={(meta?.labels ?? []).map((l) => l.name)}
        placeholder="Add a label"
        validate={(v) => (v.length > 50 || v.includes(",") || /[\u0000-\u001f]/.test(v) ? `Labels can't contain commas or control characters: '${v}'` : null)}
      />
      {err && (
        <div className="dialog-error selectable" role="alert">
          {err}
        </div>
      )}
    </Modal>
  );
}

type Method = "merge" | "squash" | "rebase";

const METHOD_LABEL: Record<Method, string> = { squash: "Squash and merge", merge: "Create a merge commit", rebase: "Rebase and merge" };
const METHOD_BUTTON: Record<Method, string> = { merge: "Create merge commit", squash: "Squash and merge", rebase: "Rebase and merge" };
const METHOD_HINT: Record<Method, string> = {
  squash: "All commits become one commit on the base branch.",
  merge: "Keeps every commit and adds a merge commit.",
  rebase: "Replays the commits onto the base branch without a merge commit.",
};

function mergeWarnings(p: PullDetailData): string[] {
  const out: string[] = [];
  if (p.checks.failed > 0) out.push(`✗ ${p.checks.failed} ${p.checks.failed === 1 ? "check" : "checks"} failing`);
  if (p.checks.pending > 0) out.push("○ Checks are still running");
  if (p.review_decision === "changes_requested") out.push("✗ Changes were requested");
  if (p.review_decision === "review_required") out.push("• A review is required");
  const state = p.merge_state.toLowerCase();
  if (state === "behind") out.push(`! ${p.base} has moved on since this branch was made.`);
  if (state === "blocked") out.push("! GitHub says merging is blocked, for example by required reviews or checks.");
  if (state === "unstable") out.push("! Some checks aren't passing.");
  return out;
}

function MergeDialog({ slug, p, onClose, onDone }: { slug: string; p: PullDetailData; onClose: () => void; onDone: () => void }) {
  const { data: meta } = useRepoMeta(slug);
  const { data: refs } = useRefs(slug);
  const methods: Method[] = meta?.merge_methods?.length ? meta.merge_methods : ["squash", "merge", "rebase"];
  const [chosen, setChosen] = useState<Method | null>(null);
  const method = chosen && methods.includes(chosen) ? chosen : methods.includes(meta?.default_method as Method) ? (meta?.default_method as Method) : methods[0];
  const [del, setDel] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const conflicts = p.mergeable === "conflicting";
  const warnings = mergeWarnings(p);
  const hasLocal = !!refs?.branches.some((b) => !b.remote && b.name === p.head);

  const merge = async () => {
    setBusy(true);
    setErr("");
    const e = await ghPost(slug, `/pulls/${p.number}/merge`, "post", { method, delete_branch: del, match_head: p.head_sha || undefined });
    setBusy(false);
    if (e) {
      setErr(e);
      toast("error", "Couldn't merge", e);
    } else {
      onDone();
      onClose();
    }
  };

  return (
    <Modal
      title={`Merge #${p.number} into ${p.base}`}
      onClose={onClose}
      width={540}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || conflicts} onClick={() => void merge()}>
            <GitMerge size={14} /> {busy ? "Merging…" : METHOD_BUTTON[method]}
          </button>
        </>
      }
    >
      {conflicts && <div className="badge danger">✗ This branch has conflicts with {p.base}. Resolve them first.</div>}
      {warnings.length > 0 && (
        <ul className="warn-list" aria-label="Warnings">
          {warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      {methods.map((m) => (
        <label key={m} className="opt-row">
          <input type="radio" name="merge-method" checked={method === m} onChange={() => setChosen(m)} />
          <div>
            <b>{METHOD_LABEL[m]}</b>
            <div className="hint">{METHOD_HINT[m]}</div>
          </div>
        </label>
      ))}
      <label className="opt-row muted">
        <input type="checkbox" checked={del} onChange={(e) => setDel(e.target.checked)} /> Delete the {p.head} branch afterwards
      </label>
      {del && hasLocal && (
        <div className="hint">This also deletes your local {p.head} branch. Hivemind first checks that no unpushed commits or uncommitted changes would be lost.</div>
      )}
      {err && (
        <div className="dialog-error selectable" role="alert">
          {err}
        </div>
      )}
    </Modal>
  );
}

const BUCKETS: Record<string, { symbol: string; word: string; tone: string }> = {
  pass: { symbol: "✓", word: "Passed", tone: "success" },
  fail: { symbol: "✗", word: "Failed", tone: "danger" },
  pending: { symbol: "○", word: "Running", tone: "warning" },
  skipping: { symbol: "-", word: "Skipped", tone: "" },
  cancel: { symbol: "✗", word: "Cancelled", tone: "danger" },
};

function ChecksTab({ slug, number }: { slug: string; number: number }) {
  const { data, error, refetch, isFetching } = usePullChecks(slug, number);
  const text = data?.error || (error ? errorText(error) : "");
  if (!data && !error) return <div className="empty"><div className="spinner" /></div>;
  if (text)
    return (
      <div className="pr-error">
        <b>Couldn't load the checks</b>
        <pre className="selectable">{text}</pre>
        <button className="btn" onClick={() => void refetch()} disabled={isFetching}>
          Try again
        </button>
      </div>
    );
  if (!data?.checks.length) return <div className="empty">No checks on this pull request.</div>;
  return (
    <div style={{ flex: 1, overflow: "auto" }}>
      {data.checks.map((c, i) => {
        const b = BUCKETS[c.bucket] ?? { symbol: "•", word: c.state || c.bucket, tone: "" };
        return (
          <div key={`${c.workflow}/${c.name}/${i}`} className="check-row">
            <span className={`badge check-state ${b.tone}`}>
              {`${b.symbol} ${b.word}`}
            </span>
            <b className="truncate">{c.name}</b>
            <span className="muted truncate grow">{c.workflow}</span>
            {c.link && (
              <button className="btn ghost sm" onClick={() => void openExternal(c.link)}>
                Details
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

function FilesTab({ slug, number, url }: { slug: string; number: number; url: string }) {
  const { data, error, refetch, isFetching } = usePullDiff(slug, number);
  const byFile = useMemo(() => splitUnifiedDiff(data?.diff ?? ""), [data]);
  if (error)
    return (
      <div className="pr-error">
        <b>Couldn't load the changed files</b>
        <pre className="selectable">{errorText(error)}</pre>
        <div className="row">
          <button className="btn" onClick={() => void refetch()} disabled={isFetching}>
            Try again
          </button>
          {url && (
            <button className="btn" onClick={() => void openExternal(url)}>
              <ExternalLink size={14} /> Open on GitHub
            </button>
          )}
        </div>
      </div>
    );
  if (!data) return <div className="empty"><div className="spinner" /></div>;
  const shown = new Map(data.files.map((f) => [f.path, f.shown]));
  const shownCount = data.files.filter((f) => f.shown).length;
  return (
    <FileDiffBrowser
      files={data.files}
      queryKey={["gh-pull-file", slug, number, data.diff.length]}
      load={async (path) => (shown.get(path) === false ? "(Not shown here because the pull request is large. Open it on GitHub to see this file.)" : (byFile.get(path) ?? ""))}
      empty="No files changed."
      header={shownCount < data.total ? <div className="hint" style={{ padding: "6px 10px" }}>Showing {shownCount} of {data.total} files.</div> : undefined}
    />
  );
}

function BranchBanner({ slug, p, refs, onCheckout }: { slug: string; p: PullDetailData; refs: Refs; onCheckout: () => void }) {
  const { data: s } = useGitSync(slug, p.head);
  const op = useScmBusy((b) => b.op);
  if (!s) return null;
  const kind = syncKind(s);
  if (kind !== "ahead" && kind !== "behind" && kind !== "diverged") return null;
  const checkedOut = refs.current === p.head && !refs.detached;
  const a = s.ahead;
  const b = s.behind;
  const blockedText = kind !== "behind" && s.push_blocked ? s.push_blocked : "";
  let text = "";
  let button: { label: string; run: () => void } | null = null;
  if (kind === "ahead") {
    text = `${a} local ${a === 1 ? "commit" : "commits"} on ${p.head} ${a === 1 ? "isn't" : "aren't"} in this pull request yet.`;
    if (!s.push_blocked) button = checkedOut ? { label: `Push ${commits(a)}`, run: () => void pushNow(slug) } : { label: "Check out to push", run: onCheckout };
  } else if (kind === "behind") {
    text = `This pull request has ${commits(b)} that ${b === 1 ? "isn't" : "aren't"} in your local ${p.head}.`;
    if (checkedOut) button = { label: "Pull", run: () => void pullNow(slug) };
  } else {
    text = `Your ${p.head} and the pull request have both changed. Pull first, then push.`;
  }
  return (
    <div className={`pr-banner ${kind === "diverged" || blockedText ? "bad" : ""}`}>
      <span className="selectable">
        {text}
        {blockedText ? ` ${blockedText}` : ""}
      </span>
      {button && (
        <button className="btn sm" disabled={!!op} onClick={button.run}>
          {button.label}
        </button>
      )}
    </div>
  );
}

type Tab = "conversation" | "commits" | "files" | "checks";

export function PullDetail({ slug, number, url = "", onChanged }: { slug: string; number: number; url?: string; onChanged: () => void }) {
  const { data: p, error, refetch, isFetching } = usePull(slug, number);
  const { data: account } = useAccount();
  const { data: refs } = useRefs(slug);
  const me = account?.user ?? "";
  const [tab, setTab] = useState<Tab>("conversation");
  const [comment, setComment] = useState("");
  const [dialog, setDialog] = useState<"merge" | "review" | "edit" | null>(null);

  if (!p) {
    if (error)
      return (
        <div className="pr-error">
          <b>Couldn't load pull request #{number}</b>
          <pre className="selectable">{errorText(error)}</pre>
          <div className="row">
            <button className="btn" onClick={() => void refetch()} disabled={isFetching}>
              Try again
            </button>
            {url && (
              <button className="btn" onClick={() => void openExternal(url)}>
                <ExternalLink size={14} /> Open on GitHub
              </button>
            )}
          </div>
        </div>
      );
    return <div className="empty"><div className="spinner" /></div>;
  }

  const done = () => {
    void refetch();
    onChanged();
  };
  const act = async (path: string, body: unknown = {}) => {
    const res = await ghAct(slug, path, body);
    done();
    return res !== undefined;
  };
  const checkout = async () => {
    if (await confirm({ title: `Check out #${p.number}?`, body: `Switches your workspace to ${p.head}.`, confirmLabel: "Check out" })) await act(`/pulls/${p.number}/state/checkout`);
  };
  const postComment = async () => {
    if (!comment.trim()) return;
    if (await act(`/pulls/${p.number}/comment`, { body: comment })) setComment("");
  };

  const timeline = [
    ...p.comments.map((c) => ({ ...c, kind: "comment" as const, state: "" })),
    ...p.reviews.filter((r) => r.body || r.state !== "commented").map((r) => ({ ...r, kind: "review" as const })),
  ].sort((a, b) => a.created.localeCompare(b.created));
  const open = p.state === "open";
  const primary = prPrimary(p, me);
  const pageUrl = p.url || url;
  const checkedOut = !!refs && refs.current === p.head && !refs.detached && !p.cross_repo;
  const mergeOff = p.draft ? "Mark it ready for review first" : p.mergeable === "conflicting" ? `This branch has conflicts with ${p.base}. Resolve them first.` : "";
  const cls = (k: string) => `btn${primary === k ? " primary" : ""}`;
  const showBanner = !!refs && !!account && refs.branches.some((b) => !b.remote && b.name === p.head && b.upstream.endsWith(`/${p.head}`)) && (!p.cross_repo || p.head_owner === account.user);

  const buttons = {
    reopen: (
      <button className={cls("reopen")} onClick={() => void act(`/pulls/${p.number}/state/reopen`)}>
        <RotateCcw size={14} /> Reopen
      </button>
    ),
    ready: (
      <button className={cls("ready")} onClick={() => void act(`/pulls/${p.number}/state/ready`)}>
        <SquareCheckBig size={14} /> Ready for review
      </button>
    ),
    merge: (
      <button className={cls("merge")} onClick={() => setDialog("merge")} disabled={!!mergeOff} title={mergeOff || "Merge this pull request"}>
        <GitMerge size={14} /> Merge…
      </button>
    ),
    review: (
      <button className={cls("review")} onClick={() => setDialog("review")} title="Comment, approve or request changes">
        <Eye size={14} /> Review…
      </button>
    ),
  };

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
            <PrBadges words={prWords(p, me)} />
            {p.mergeable === "conflicting" && <span className="badge danger">✗ Conflicts</span>}
            <span className="muted">
              <b>@{p.author}</b> wants to merge <code>{p.cross_repo && p.head_owner ? `${p.head_owner}:` : ""}{p.head}</code> into <code>{p.base}</code> · {timeAgo(p.updated)}
            </span>
            <span className="muted">
              <span style={{ color: "var(--success)" }}>+{p.additions}</span> <span style={{ color: "var(--danger)" }}>-{p.deletions}</span> in {p.changed_files} files
            </span>
          </div>
        </div>
        <div className="pr-actions">
          {primary && buttons[primary]}
          {open && primary !== "merge" && buttons.merge}
          {open && primary !== "review" && buttons.review}
          {open && (
            <button className="btn" onClick={() => setDialog("edit")} title="Edit title, description, base, reviewers and labels">
              <Pencil size={14} /> Edit
            </button>
          )}
          {open && (
            <button className="btn" disabled={checkedOut} onClick={() => void checkout()} title={checkedOut ? `${p.head} is your current branch` : `Switch your workspace to ${p.head}`}>
              <GitBranch size={14} /> {checkedOut ? "Checked out" : "Check out"}
            </button>
          )}
          <button className="btn" onClick={() => void openExternal(pageUrl)} disabled={!pageUrl}>
            <ExternalLink size={14} /> Open on GitHub
          </button>
          <Menu
            trigger={<MoreHorizontal size={15} />}
            items={[
              { label: "Mark ready for review", hidden: !p.draft || !open || primary === "ready", onClick: () => void act(`/pulls/${p.number}/state/ready`) },
              { label: "Convert to draft", hidden: !open || p.draft, onClick: () => void act(`/pulls/${p.number}/state/draft`) },
              {
                label: "Ask Claude to review it",
                icon: <Sparkles size={13} />,
                onClick: () => emit("terminal:send", { text: `Review GitHub pull request #${p.number} (${p.title}). Use gh pr diff ${p.number} and gh pr view ${p.number}; list problems by severity.`, submit: true }),
              },
              { divider: true, label: "", hidden: !open },
              {
                label: "Close pull request",
                danger: true,
                hidden: !open,
                onClick: async () => {
                  if (await confirm({ title: `Close #${p.number} without merging?`, confirmLabel: "Close", tone: "danger" })) await act(`/pulls/${p.number}/state/close`);
                },
              },
              { label: "Reopen", hidden: p.state !== "closed" || primary === "reopen", onClick: () => void act(`/pulls/${p.number}/state/reopen`) },
            ]}
          />
        </div>
      </div>
      {showBanner && refs && <BranchBanner slug={slug} p={p} refs={refs} onCheckout={() => void checkout()} />}
      <div className="scm-tabs">
        <button className={tab === "conversation" ? "active" : ""} onClick={() => setTab("conversation")}>
          Conversation <span className="badge">{timeline.length}</span>
        </button>
        <button className={tab === "commits" ? "active" : ""} onClick={() => setTab("commits")}>
          Commits <span className="badge">{p.commits.length}</span>
        </button>
        <button className={tab === "files" ? "active" : ""} onClick={() => setTab("files")}>
          Files <span className="badge">{p.changed_files}</span>
        </button>
        <button className={tab === "checks" ? "active" : ""} onClick={() => setTab("checks")}>
          Checks <span className="badge">{p.checks.total}</span>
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
            <MarkdownEditor label="Comment" value={comment} onChange={setComment} placeholder="Leave a comment (Ctrl+Enter to post)" onSubmit={() => void postComment()} />
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button className="btn primary" disabled={!comment.trim()} onClick={() => void postComment()}>
                <Send size={13} /> Comment
              </button>
            </div>
          </div>
        </div>
      )}
      {tab === "files" && <FilesTab slug={slug} number={number} url={pageUrl} />}
      {tab === "checks" && <ChecksTab slug={slug} number={number} />}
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
      {dialog === "merge" && <MergeDialog slug={slug} p={p} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === "review" && <ReviewDialog slug={slug} p={p} me={me} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === "edit" && <EditDialog slug={slug} p={p} onClose={() => setDialog(null)} onDone={done} />}
    </>
  );
}
