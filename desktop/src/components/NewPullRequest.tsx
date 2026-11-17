import { useQueryClient } from "@tanstack/react-query";
import { ExternalLink, GitPullRequest, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { emit } from "@/lib/bus";
import { type NewPrRequest, prompt } from "@/lib/dialogs";
import { pullNow, pushNow, syncKind, syncWords, useGitSync, useScmBusy } from "@/lib/gitsync";
import { openExternal } from "@/lib/open";
import { GH_KEYS, GIT_KEYS, keysFor } from "@/lib/queries";
import { gitAct, ghBase, useAccount, useCompare, usePulls, useRefs, useRepo, useRepoMeta, useScmNav } from "@/lib/scm";
import { errorText, toast } from "@/lib/toast";
import { useApp } from "@/store";
import { LinkGitHub } from "@/views/scm/LinkGitHub";
import { branchOptions, labelError, reviewerError } from "@/views/scm/PullDetail";
import { CommitRows } from "@/views/scm/SyncPanel";
import "@/views/scm/pulls.css";
import { ChipsInput } from "./ChipsInput";
import { MarkdownEditor } from "./MarkdownEditor";
import { Modal } from "./Modal";

const NO_REPO = "This workspace isn't connected to a GitHub repository.";
const SAME_BRANCH = "Create a branch for these commits first, then open the pull request from it.";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function NewPullRequestDialog({ req, onClose }: { req: NewPrRequest; onClose: () => void }) {
  const slug = useApp((s) => s.slug)!;
  const qc = useQueryClient();
  const op = useScmBusy((b) => b.op);
  const { data: account } = useAccount();
  const { data: refs } = useRefs(slug);
  const { data: repo } = useRepo(slug);
  const hasRepo = !!repo?.repo;
  const { data: meta } = useRepoMeta(slug, hasRepo);
  const local = (refs?.branches ?? []).filter((b) => !b.remote);
  const [head, setHead] = useState(req.head ?? refs?.current ?? "");
  const [base, setBase] = useState(req.base ?? "");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState(false);
  const [reviewers, setReviewers] = useState<string[]>([]);
  const [labels, setLabels] = useState<string[]>([]);
  const [pushFirst, setPushFirst] = useState(true);
  const [previewTab, setPreviewTab] = useState<"commits" | "files" | null>(null);
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);

  const defaultBranch = repo?.repo?.default_branch ?? "";
  useEffect(() => {
    if (!base && defaultBranch) setBase(defaultBranch);
    else if (!base && local.some((b) => b.name === "main")) setBase("main");
  }, [defaultBranch, base, local]);
  useEffect(() => {
    if (!head && refs?.current) setHead(refs.current);
  }, [refs, head]);

  const { data: sync } = useGitSync(slug, head);
  const { data: existingList } = usePulls(slug, "open", hasRepo && !!head, head);
  const existing = existingList?.pulls.find((p) => p.head === head && !p.cross_repo);

  const remote = sync?.remote || refs?.remotes[0]?.name || "";
  const compareBase = base && refs?.branches.some((b) => b.remote && b.name === `${remote}/${base}`) ? `${remote}/${base}` : base;
  const { data: preview } = useCompare(slug, compareBase, head);

  useEffect(() => {
    if (touched || !preview || preview.error) return;
    if (preview.commits.length === 1) setTitle(preview.commits[0].subject);
    else if (head) setTitle(head.replace(/^(feature|fix|chore|hivemind)\//, "").replace(/[-_]/g, " ").replace(/^\w/, (c) => c.toUpperCase()));
  }, [preview, head, touched]);

  const fillFromCommits = () => {
    if (!preview) return;
    setBody(preview.commits.map((c) => `- ${c.subject}`).reverse().join("\n"));
  };

  const kind = sync ? syncKind(sync) : "none";
  const words = sync ? syncWords(sync) : null;
  const isCurrent = !!refs && refs.current === head && !refs.detached;
  const sameBranch = !!head && head === base;
  const needsPush = kind === "unpublished" || kind === "gone" || kind === "ahead";
  const forced = kind === "unpublished" || kind === "gone";
  const push = needsPush && (forced || pushFirst);
  const blocked = !!sync?.push_blocked && needsPush;
  const noRemote = kind === "no-remote";
  const diverged = kind === "diverged";
  const baseList = useMemo(() => branchOptions(refs, defaultBranch), [refs, defaultBranch]);
  const headList = useMemo(() => [...new Set([head, ...local.map((b) => b.name)].filter(Boolean))], [head, local]);

  const reason = !hasRepo && repo ? NO_REPO : noRemote ? "Add a remote first." : "";
  const canCreate = !busy && !!sync && !!title.trim() && !!head && !!base && !sameBranch && !existing && !(repo && !hasRepo) && !noRemote && !diverged && !(blocked && push);

  const createBranch = async () => {
    const name = await prompt({ title: "Create a branch", confirmLabel: "Create and switch", input: { label: "Branch name", placeholder: "feature/settings-page" } });
    if (!name) return;
    if ((await gitAct(slug, "/branch", { name, switch: true })) !== undefined) setHead(name);
  };

  const create = async () => {
    setBusy(true);
    try {
      const res = await api().post<{ url: string; message: string; number: number | null }>(`${ghBase(slug)}/pulls`, { title: title.trim(), body, base, head, draft, push, reviewers, labels });
      toast("success", res.message || "Pull request opened", res.url || undefined, undefined, res.url ? { label: "Open on GitHub", run: () => void openExternal(res.url) } : undefined);
      for (const queryKey of keysFor(slug, ...new Set([...GH_KEYS, ...GIT_KEYS]))) void qc.invalidateQueries({ queryKey });
      onClose();
      if (res.number) useScmNav.getState().openPr(res.number);
    } catch (e) {
      toast("error", "Couldn't open the pull request", errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (account && !account.logged_in) {
    return (
      <Modal title="Open a pull request" onClose={onClose} width={520}>
        <LinkGitHub slug={slug} />
      </Modal>
    );
  }

  return (
    <Modal
      title={
        <span className="row">
          <GitPullRequest size={16} color="var(--accent)" /> Open a pull request{repo?.repo ? <span className="muted"> on {repo.repo.name}</span> : null}
        </span>
      }
      onClose={onClose}
      width={760}
      footer={
        <>
          <label className="row muted" style={{ marginRight: "auto", cursor: "pointer" }}>
            <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> Open as draft
          </label>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!canCreate} title={reason || undefined} onClick={() => void create()}>
            {busy ? "Opening…" : `${push ? "Push and open" : "Open"} ${draft ? "draft" : "pull request"}`}
          </button>
        </>
      }
    >
      {repo && !hasRepo && (
        <div className="pr-box warn">
          <span className="selectable">{repo.error || NO_REPO}</span>
          <div className="row">
            <button
              className="btn sm"
              onClick={() => emit("terminal:send", { text: "Create a GitHub repository for this workspace with gh repo create (private), add it as origin and push the current branch.", submit: true })}
            >
              <Sparkles size={13} /> Ask Claude to create it
            </button>
            <button className="btn sm" onClick={() => void qc.invalidateQueries({ queryKey: ["gh-repo", slug] })}>
              Check again
            </button>
          </div>
        </div>
      )}
      {existing && (
        <div className="pr-box">
          <span className="selectable">
            A pull request for {head} is already open: #{existing.number} {existing.title}
          </span>
          <div className="row">
            <button
              className="btn primary sm"
              onClick={() => {
                onClose();
                useScmNav.getState().openPr(existing.number);
              }}
            >
              View pull request
            </button>
            {isCurrent && sync && kind === "ahead" && !sync.push_blocked && (
              <button className="btn sm" disabled={!!op} onClick={() => void pushNow(slug)}>
                Push {plural(sync.ahead, "commit")} to update it
              </button>
            )}
          </div>
        </div>
      )}
      <div className="pr-form" hidden={!!existing}>
        <div className="row" style={{ gap: 10 }}>
          <div className="field grow">
            <label htmlFor="pr-new-base">Merge into (base)</label>
            <select id="pr-new-base" className="select" value={base} onChange={(e) => setBase(e.target.value)}>
              <option value="">Pick a branch</option>
              {baseList.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>
          <span style={{ marginTop: 22 }}>←</span>
          <div className="field grow">
            <label htmlFor="pr-new-head">From (your branch)</label>
            <select id="pr-new-head" className="select" value={head} onChange={(e) => setHead(e.target.value)}>
              {headList.map((name) => {
                const b = local.find((x) => x.name === name);
                return (
                  <option key={name} value={name}>
                    {name}
                    {b && !b.upstream ? "  (will be published)" : ""}
                  </option>
                );
              })}
            </select>
          </div>
        </div>
        {sameBranch && (
          <div className="pr-box warn">
            <span className="selectable">{SAME_BRANCH}</span>
            <div>
              <button className="btn sm" onClick={() => void createBranch()}>
                Create branch
              </button>
            </div>
          </div>
        )}
        {noRemote && (
          <div className="pr-box bad">
            <span>✗ Add a remote first.</span>
          </div>
        )}
        {diverged && sync && words && (
          <div className="pr-box bad">
            <span className="selectable">✗ {words.detail}</span>
            {isCurrent && (
              <div>
                <button className="btn sm" disabled={!!op} onClick={() => void pullNow(slug)}>
                  Pull
                </button>
              </div>
            )}
          </div>
        )}
        {needsPush && sync && words && (
          <div className="pr-box">
            <b>Push first</b>
            <span className="selectable">{words.detail}</span>
            <CommitRows commits={sync.outgoing} total={sync.ahead} empty="No commits to push." />
            <label className={`opt-row ${forced ? "off" : ""}`}>
              <input type="checkbox" checked={forced || pushFirst} disabled={forced} onChange={(e) => setPushFirst(e.target.checked)} /> Push these commits before opening the pull request
            </label>
            {forced && <span className="hint">The branch must be on GitHub before a pull request can use it.</span>}
          </div>
        )}
        {blocked && sync && (
          <div className="pr-box bad">
            <span className="selectable">✗ {sync.push_blocked}</span>
            {push && <span className="hint">Untick Push first to open the pull request without pushing.</span>}
          </div>
        )}
        <div className="field">
          <label htmlFor="pr-new-title">Title</label>
          <input id="pr-new-title" className="input" value={title} onChange={(e) => (setTitle(e.target.value), setTouched(true))} placeholder="Add dark mode to settings" />
        </div>
        <div className="row" style={{ justifyContent: "flex-end", gap: 4 }}>
          <button className="btn ghost sm" onClick={fillFromCommits} disabled={!preview?.commits.length}>
            Fill from commits
          </button>
          <button
            className="btn ghost sm"
            onClick={() => {
              emit("terminal:send", { text: `Write a pull request description (what changed, why, how to test) for the commits on ${head} that aren't on ${base}. Only print the description.`, submit: true });
              toast("info", "Asked Claude", "Paste its description here when it's done.");
            }}
          >
            <Sparkles size={12} /> Ask Claude
          </button>
        </div>
        <MarkdownEditor label="Description" value={body} onChange={setBody} minHeight={140} placeholder={"## What\n\n## Why\n\n## How to test"} />
        <div className="row" style={{ gap: 10, alignItems: "flex-start" }}>
          <div className="grow">
            <ChipsInput label="Reviewers" values={reviewers} onChange={setReviewers} suggestions={(meta?.assignable ?? []).filter((u) => u !== account?.user)} placeholder="Add a user or org/team" validate={reviewerError} />
          </div>
          <div className="grow">
            <ChipsInput label="Labels" values={labels} onChange={setLabels} suggestions={(meta?.labels ?? []).map((l) => l.name)} placeholder="Add a label" validate={labelError} />
          </div>
        </div>
        {preview && !preview.error && (
          <div className="col" style={{ gap: 6 }}>
            <div className="pr-preview-tabs">
              <button className="btn ghost sm" aria-pressed={previewTab === "commits"} onClick={() => setPreviewTab(previewTab === "commits" ? null : "commits")}>
                Commits ({preview.commits.length})
              </button>
              <button className="btn ghost sm" aria-pressed={previewTab === "files"} onClick={() => setPreviewTab(previewTab === "files" ? null : "files")}>
                Files ({preview.files.length})
              </button>
              {preview.commits.length === 0 && <span className="hint" style={{ color: "var(--warning)", alignSelf: "center" }}>! Nothing to merge yet</span>}
            </div>
            {previewTab === "commits" && <CommitRows commits={preview.commits} total={preview.commits.length} empty="No commits." />}
            {previewTab === "files" && (
              <div className="pr-files">
                {preview.files.map((f) => (
                  <div key={f.path} className="pr-file-line">
                    <span className="mono truncate grow" title={f.path}>
                      {f.path}
                    </span>
                    {f.binary ? (
                      <span className="muted">bin</span>
                    ) : (
                      <span className="diffstat">
                        <span className="add">+{f.added}</span> <span className="del">-{f.removed}</span>
                      </span>
                    )}
                  </div>
                ))}
                {preview.files.length === 0 && <div className="muted pad">No files changed.</div>}
              </div>
            )}
          </div>
        )}
        {preview?.error && <div className="hint selectable">{preview.error}</div>}
        {repo?.repo?.url && (
          <button className="btn ghost sm" style={{ alignSelf: "flex-start" }} onClick={() => void openExternal(repo.repo!.url)}>
            <ExternalLink size={12} /> {repo.repo.url}
          </button>
        )}
      </div>
    </Modal>
  );
}
