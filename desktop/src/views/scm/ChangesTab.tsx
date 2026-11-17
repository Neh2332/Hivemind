import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Check, Minus, Plus, Sparkles, Undo2 } from "lucide-react";
import { useState } from "react";
import { DiffView } from "@/components/DiffView";
import { Menu } from "@/components/Menu";
import { SplitView } from "@/components/SplitView";
import { api } from "@/lib/api";
import { emit } from "@/lib/bus";
import { confirm, prompt } from "@/lib/dialogs";
import { commitNow, type SyncState, syncKind, useScmBusy } from "@/lib/gitsync";
import { gitAct, gitBase } from "@/lib/scm";
import { SyncBanner } from "./SyncPanel";

const AMEND_PUSH = "Amending rewrites the last commit. Push it from a terminal if it was already pushed.";

export interface Change {
  path: string;
  orig: string;
  index: string;
  work: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
}

export interface GitStatus {
  available: boolean;
  is_repo: boolean;
  branch: string;
  detached: boolean;
  upstream: string;
  ahead: number;
  behind: number;
  no_commits: boolean;
  operation: string;
  error: string;
  changes: Change[];
  remotes: { name: string; url: string }[];
  last_message: string;
}

const code = (c: Change, staged: boolean) => {
  if (c.untracked) return "U";
  if (c.conflicted) return "!";
  const ch = (staged ? c.index : c.work).trim();
  return ch === "?" ? "U" : ch || "M";
};

export function pushBlockReason(s: SyncState): string {
  if (s.detached) return "You're not on a branch. Create a branch first, then push.";
  if (!s.remotes.length) return "This repository has no remote. Add one first (Stashes, tags and remotes).";
  if (s.upstream && !s.upstream_gone && s.ahead > 0 && s.behind > 0) return "Pull first, then push.";
  return s.push_blocked;
}

interface Props {
  slug: string;
  st: GitStatus;
  sync: SyncState | undefined;
  refresh: () => void;
  onAddRemote?: () => void;
  onCreateBranch?: () => void;
}

export function ChangesTab({ slug, st, sync, refresh, onAddRemote, onCreateBranch }: Props) {
  const base = gitBase(slug);
  const qc = useQueryClient();
  const op = useScmBusy((b) => b.op);
  const [sel, setSel] = useState<{ path: string; staged: boolean } | null>(null);
  const [message, setMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const [busy, setBusy] = useState(false);
  const { data: diff } = useQuery({
    queryKey: ["git-diff", slug, sel?.path, sel?.staged],
    queryFn: () => api().get<{ diff: string }>(`${base}/diff?path=${encodeURIComponent(sel!.path)}&staged=${sel!.staged}`),
    enabled: !!sel && st.changes.some((c) => c.path === sel.path),
  });

  const act = async (path: string, body: unknown = {}, success?: string) => {
    setBusy(true);
    await gitAct(slug, path, body, success);
    setBusy(false);
    refresh();
    void qc.invalidateQueries({ queryKey: ["git-diff", slug] });
  };

  const staged = st.changes.filter((c) => c.staged || c.conflicted);
  const unstaged = st.changes.filter((c) => c.unstaged || c.untracked);

  const doCommit = async (andPush = false) => {
    if (!message.trim() && !amend) return;
    const all = !amend && staged.length === 0;
    if (all && !(await confirm({ title: "Nothing is staged. Commit all changes?", confirmLabel: "Commit all" }))) return;
    if (await commitNow(slug, { message, all, amend }, andPush)) {
      setMessage("");
      setAmend(false);
    }
    void qc.invalidateQueries({ queryKey: ["git-diff", slug] });
  };

  const kind = sync ? syncKind(sync) : "none";
  const pushOff = sync ? pushBlockReason(sync) : "";
  const pushLabel = kind === "unpublished" || kind === "gone" ? "Commit and publish" : "Commit and push";
  const cantCommit = !!op || busy || (!message.trim() && !amend) || (!st.changes.length && !amend);

  const stash = async () => {
    const msg = await prompt({ title: "Stash your changes", confirmLabel: "Stash", input: { label: "Name for this stash", placeholder: "wip: settings page" } });
    if (msg !== null) await act("/stash", { message: msg, include_untracked: true });
  };

  const fileRow = (c: Change, isStaged: boolean) => (
    <div
      key={`${isStaged}-${c.path}`}
      className={`list-item git-file ${sel?.path === c.path && sel.staged === isStaged ? "active" : ""}`}
      onClick={() => setSel({ path: c.path, staged: isStaged })}
      title={c.orig ? `${c.orig} → ${c.path}` : c.path}
    >
      <span className="truncate grow mono">{c.path}</span>
      <span className="git-actions">
        {isStaged ? (
          <button className="btn ghost icon sm" title="Unstage" disabled={busy} onClick={(e) => (e.stopPropagation(), void act("/unstage", { paths: [c.path] }))}>
            <Minus size={13} />
          </button>
        ) : (
          <>
            <button
              className="btn ghost icon sm"
              title="Discard changes"
              disabled={busy}
              onClick={async (e) => {
                e.stopPropagation();
                const ok = await confirm({ title: `Discard changes to ${c.path}?`, body: c.untracked ? "The new file is deleted." : "This can't be undone.", confirmLabel: "Discard", tone: "danger" });
                if (ok) await act("/discard", { paths: [c.path] });
              }}
            >
              <Undo2 size={13} />
            </button>
            <button className="btn ghost icon sm" title="Stage" disabled={busy} onClick={(e) => (e.stopPropagation(), void act("/stage", { paths: [c.path] }))}>
              <Plus size={13} />
            </button>
          </>
        )}
      </span>
      <span className={`git-code c-${code(c, isStaged)}`}>{code(c, isStaged)}</span>
    </div>
  );

  return (
    <SplitView id="scm.changes">
      <div className="split-side" style={{ display: "flex", flexDirection: "column" }}>
        <div className="git-commit">
          <textarea
            className="textarea"
            placeholder={amend ? "New message for the last commit (leave empty to keep it)" : `Message (Ctrl+Enter to commit on ${st.branch || "this branch"})`}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && void doCommit(false)}
            style={{ minHeight: 72 }}
          />
          <label className="row muted" style={{ fontSize: 12, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={amend}
              disabled={st.no_commits}
              onChange={(e) => {
                setAmend(e.target.checked);
                if (e.target.checked && !message.trim()) setMessage(st.last_message);
              }}
            />
            Amend the last commit
          </label>
          <div className="row" style={{ flexWrap: "wrap" }}>
            <button className="btn primary grow" disabled={cantCommit} onClick={() => void doCommit(false)}>
              <Check size={14} /> {amend ? "Amend" : `Commit${staged.length ? "" : " all"}`}
            </button>
            <button
              className="btn"
              disabled={cantCommit || !sync || !!pushOff || amend}
              title={amend ? AMEND_PUSH : pushOff || (kind === "unpublished" || kind === "gone" ? "Commit, then publish the branch" : "Commit, then push")}
              onClick={() => void doCommit(true)}
            >
              {pushLabel}
            </button>
            <button
              className="btn icon"
              title="Ask Claude to write the message"
              onClick={() =>
                emit("terminal:send", {
                  text: "Write a Conventional Commits message for the currently staged changes (or all changes if nothing is staged). Only print the message, don't commit.",
                  submit: true,
                })
              }
            >
              <Sparkles size={14} />
            </button>
            <Menu
              trigger={<span style={{ fontSize: 16, lineHeight: 1 }}>⋯</span>}
              items={[
                { label: "Stash all changes…", icon: <Archive size={13} />, onClick: () => void stash(), hidden: !st.changes.length },
                { label: "Stage all", onClick: () => void act("/stage-all"), hidden: !unstaged.length },
                { label: "Unstage all", onClick: () => void act("/unstage-all"), hidden: !staged.length },
                { divider: true, label: "" },
                {
                  label: "Undo last commit (keep changes)",
                  hidden: st.no_commits,
                  onClick: async () => {
                    if (await confirm({ title: "Undo the last commit?", body: "The commit is removed and its changes stay staged.", confirmLabel: "Undo commit" }))
                      await act("/undo-commit");
                  },
                },
                {
                  label: "Discard all changes…",
                  danger: true,
                  hidden: !unstaged.length,
                  onClick: async () => {
                    if (await confirm({ title: "Discard every unstaged change?", body: "New files are deleted too. This can't be undone.", confirmLabel: "Discard all", tone: "danger" }))
                      await act("/discard", { paths: unstaged.map((c) => c.path) });
                  },
                },
              ]}
            />
          </div>
        </div>
        {sync && <SyncBanner slug={slug} s={sync} onAddRemote={onAddRemote} onCreateBranch={onCreateBranch} />}
        <div className="git-files">
          {staged.length > 0 && (
            <>
              <div className="git-group">
                <span>Staged · {staged.length}</span>
                <button className="btn ghost sm" onClick={() => void act("/unstage-all")}>
                  Unstage all
                </button>
              </div>
              {staged.map((c) => fileRow(c, true))}
            </>
          )}
          <div className="git-group">
            <span>Changes · {unstaged.length}</span>
            {unstaged.length > 0 && (
              <button className="btn ghost sm" onClick={() => void act("/stage-all")}>
                Stage all
              </button>
            )}
          </div>
          {unstaged.map((c) => fileRow(c, false))}
          {st.changes.length === 0 && <div className="muted pad">The working tree is clean.</div>}
        </div>
      </div>
      <div className="split-main" style={{ overflow: "auto", background: "var(--bg-sunken)" }}>
        {sel && st.changes.some((c) => c.path === sel.path) ? <DiffView diff={diff?.diff ?? ""} /> : <div className="empty">Pick a file to see what changed.</div>}
      </div>
    </SplitView>
  );
}
