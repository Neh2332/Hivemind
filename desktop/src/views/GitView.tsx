import { PageHeader } from "@/components/shell/PageHeader";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ChevronDown, CloudDownload, GitBranch, Plus, RefreshCw, Sparkles } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { Menu, type MenuItem } from "@/components/Menu";
import { type ReactNode, useState } from "react";
import { api } from "@/lib/api";
import { emit } from "@/lib/bus";
import { confirm, prompt, useDialogs } from "@/lib/dialogs";
import { fetchNow, primarySync, pullNow, pushNow, syncKind, useGitSync, useScmBusy } from "@/lib/gitsync";
import { GIT_KEYS } from "@/lib/queries";
import { type GhAccount, ghBase, gitAct, gitBase, type Pull, useRefs, useScmNav } from "@/lib/scm";
import { errorText } from "@/lib/toast";
import { useApp } from "@/store";
import { BranchesTab } from "./scm/BranchesTab";
import { ChangesTab, type GitStatus, pushBlockReason } from "./scm/ChangesTab";
import { CompareTab } from "./scm/CompareTab";
import { HistoryTab } from "./scm/HistoryTab";
import { Failed, Loading } from "@/components/LoadState";
import { ScmTabs } from "./scm/ScmTabs";
import { StashTagsTab } from "./scm/StashTagsTab";
import { SyncSummary } from "./scm/SyncPanel";
import "./GitView.css";
import "./scm/scm.css";

type Tab = "changes" | "history" | "branches" | "compare" | "stash";

type PullPage = { pulls: Pull[]; error: string };

const openPulls = (slug: string, head: string) =>
  api().get<PullPage>(`${ghBase(slug)}/pulls?${new URLSearchParams(head ? { state: "open", head } : { state: "open" })}`);

function useCachedPr(slug: string, branch: string): Pull | undefined {
  const byHead = useQuery({ queryKey: ["gh-pulls", slug, "open", branch], queryFn: () => openPulls(slug, branch), enabled: false });
  const all = useQuery({ queryKey: ["gh-pulls", slug, "open", ""], queryFn: () => openPulls(slug, ""), enabled: false });
  if (!branch) return undefined;
  const mine = (p: Pull) => p.head === branch && !p.cross_repo;
  return byHead.data?.pulls.find(mine) ?? all.data?.pulls.find(mine);
}

export function GitView() {
  const slug = useApp((s) => s.slug)!;
  const base = gitBase(slug);
  const qc = useQueryClient();
  const openNewPr = useDialogs((s) => s.openNewPr);
  const [tab, setTab] = useState<Tab>("changes");
  const [historyRef, setHistoryRef] = useState<string | undefined>();
  const [compare, setCompare] = useState<{ base: string; head: string } | undefined>();
  const op = useScmBusy((b) => b.op);

  const { data: st, refetch, error } = useQuery({ queryKey: ["git", slug], queryFn: () => api().get<GitStatus>(`${base}/status`), refetchInterval: 4000 });
  const { data: refs } = useRefs(slug);
  const { data: sync } = useGitSync(slug, "", 4000);
  const head = sync?.branch ?? st?.branch ?? "";
  const cachedPr = useCachedPr(slug, head);

  const refresh = () => {
    void refetch();
    for (const k of GIT_KEYS.filter((k) => k !== "git")) void qc.invalidateQueries({ queryKey: [k, slug] });
  };

  const refreshClick = () => {
    refresh();
    if (head && qc.getQueryData<GhAccount>(["gh-account"])?.logged_in)
      void qc.fetchQuery({ queryKey: ["gh-pulls", slug, "open", head], queryFn: () => openPulls(slug, head), staleTime: 0 }).catch(() => undefined);
  };

  const newBranch = async (title: string) => {
    const n = await prompt({ title, confirmLabel: "Create and switch", input: { label: "Branch name", placeholder: "feature/settings-page" } });
    if (n) {
      await gitAct(slug, "/branch", { name: n, switch: true });
      refresh();
    }
  };

  const switchTo = async (name: string) => {
    if (!st || (!st.detached && name === st.branch)) return;
    if (st.changes.length && !(await confirm({ title: `Switch to ${name}?`, body: "You have uncommitted changes. Git carries them over when it can, and refuses if they'd be overwritten.", confirmLabel: "Switch" })))
      return;
    await gitAct(slug, "/checkout", { name }, `Switched to ${name}.`);
    refresh();
  };

  if (!st || !st.available || !st.is_repo)
    return (
      <div className="view">
        <PageHeader title="Source control" />
        {!st && error ? (
          <Failed title="Couldn't read the repository" detail={errorText(error)} onRetry={() => void refetch()} />
        ) : !st ? (
          <Loading what="source control" />
        ) : !st.available ? (
          <EmptyState icon={<GitBranch size={22} />} title="Git isn't installed" body="Install Git for Windows to use source control here, then come back to this page." />
        ) : (
          <EmptyState
            icon={<GitBranch size={22} />}
            title="Not a git repository"
            body="Start tracking this workspace with git to commit, branch and open pull requests from here."
            action={{ label: "Ask Claude to set it up", onClick: () => emit("terminal:send", { text: "Initialize a git repository here with a sensible .gitignore and make the first commit." }) }}
          />
        )}
      </div>
    );

  const primary = sync ? primarySync(sync) : null;
  const kind = sync ? syncKind(sync) : "none";
  const publish = kind === "unpublished" || kind === "gone";
  const pushOff = sync ? pushBlockReason(sync) || (sync.no_commits ? "There is nothing to push until you make a commit." : "") : "";
  const pushLabel =
    op === "push"
      ? publish
        ? "Publishing…"
        : "Pushing…"
      : sync && sync.ahead > 0 && sync.upstream && !sync.upstream_gone
        ? `Push ${sync.ahead} ${sync.ahead === 1 ? "commit" : "commits"}`
        : publish
          ? "Publish branch"
          : "Push";
  const canCreatePr = !st.detached && !!sync?.remotes.length;
  const defaultBranch = qc.getQueryData<{ repo: { default_branch: string } | null }>(["gh-repo", slug])?.repo?.default_branch;
  const onDefault = defaultBranch ? head === defaultBranch : head === "main" || head === "master";
  const prPrimary = primary ? "" : cachedPr ? "view" : canCreatePr && !onDefault ? "create" : "";

  const tabs: [Tab, string, number?][] = [
    ["changes", "Changes", st.changes.length],
    ["history", "History"],
    ["branches", "Branches", refs?.branches.filter((b) => !b.remote).length],
    ["compare", "Compare"],
    ["stash", "Stashes, tags and remotes", refs?.stashes.length],
  ];

  return (
    <div className="view">
      <PageHeader
        title="Source control"
        actions={
          <>
            <Menu
              className="btn scm-branch"
              align="left"
              title="Switch branch"
              trigger={
                <>
                  <GitBranch size={14} aria-hidden="true" />
                  Branch: {st.detached ? "detached HEAD" : st.branch}
                  <ChevronDown size={14} aria-hidden="true" />
                </>
              }
              items={[
                ...(refs ? refs.branches.filter((b) => !b.remote).map((b) => b.name) : st.branch ? [st.branch] : []).map(
                  (name): MenuItem => ({ label: name, checked: !st.detached && name === st.branch, onClick: () => void switchTo(name) }),
                ),
                { label: "", divider: true },
                { label: "New branch…", icon: <Plus size={14} aria-hidden="true" />, onClick: () => void newBranch(`New branch from ${st.branch || "HEAD"}`) },
              ]}
            />
            {sync && <SyncSummary s={sync} onClick={() => setTab("changes")} />}
            <div className="grow" />
            <button className="btn ghost icon" onClick={refreshClick} aria-label="Refresh" title="Refresh">
              <RefreshCw size={14} />
            </button>
            {primary && (primary.action === "add-remote" || primary.action === "branch") && (
              <button className="btn primary" disabled={!!op} onClick={() => (primary.action === "add-remote" ? setTab("stash") : void newBranch("Create a branch here"))}>
                {primary.label}
              </button>
            )}
            <button className="btn" disabled={!!op || !sync?.remotes.length} onClick={() => void fetchNow(slug)} title="Download new commits and branches without changing your files">
              <CloudDownload size={14} /> {op === "fetch" ? "Fetching…" : "Fetch"}
            </button>
            <button
              className={`btn ${primary?.action === "pull" ? "primary" : ""}`}
              disabled={!!op || !sync?.upstream || !!sync.upstream_gone}
              onClick={() => void pullNow(slug)}
              title={sync?.upstream_gone ? "The upstream branch was deleted, so there is nothing to pull." : "Fetch and merge the tracked branch"}
            >
              <ArrowDown size={14} /> {op === "pull" ? "Pulling…" : sync && sync.behind > 0 ? `Pull ${sync.behind}` : "Pull"}
            </button>
            <button
              className={`btn ${primary?.action === "push" || primary?.action === "publish" ? "primary" : ""}`}
              disabled={!!op || !sync || !!pushOff}
              onClick={() => void pushNow(slug)}
              title={pushOff || (publish ? "Publish this branch to the remote" : sync?.upstream ? `Push to ${sync.upstream}` : "Push this branch")}
            >
              <ArrowUp size={14} /> {pushLabel}
            </button>
            {cachedPr ? (
              <button className={`btn ${prPrimary === "view" ? "primary" : ""}`} disabled={!!op} onClick={() => useScmNav.getState().openPr(cachedPr.number)} title="Open this pull request in Hivemind">
                View pull request #{cachedPr.number}
              </button>
            ) : (
              <button
                className={`btn ${prPrimary === "create" ? "primary" : ""}`}
                disabled={!!op || !canCreatePr}
                onClick={() => openNewPr({ head })}
                title={canCreatePr ? "Open a pull request for this branch" : "You need a branch and a remote to open a pull request."}
              >
                Create pull request
              </button>
            )}
          </>
        }
      />
      {(st.operation || refs?.operation) && (
        <div className="op-banner">
          <b>A {st.operation || refs?.operation} is in progress.</b>
          <span className="grow">
            {st.changes.some((c) => c.conflicted) ? "Resolve the conflicted files (marked !), stage them, then continue." : "Continue when you're ready, or abort to go back."}
          </span>
          <button className="btn sm" onClick={() => void gitAct(slug, "/operation/continue").then(refresh)}>
            Continue
          </button>
          <button
            className="btn sm danger"
            onClick={async () => {
              if (await confirm({ title: `Abort the ${st.operation}?`, body: "Your branch goes back to how it was before it started.", confirmLabel: "Abort", tone: "danger" }))
                await gitAct(slug, "/operation/abort").then(refresh);
            }}
          >
            Abort
          </button>
          <button className="btn sm" onClick={() => emit("terminal:send", { text: `There's a git ${st.operation} in progress with conflicts. Resolve them, keeping both sides' intent, then stage the files.`, submit: true })}>
            <Sparkles size={13} /> Ask Claude
          </button>
        </div>
      )}
      <ScmTabs
        label="Source control"
        value={tab}
        onChange={setTab}
        tabs={tabs.map(([key, label, n]): [Tab, ReactNode] => [
          key,
          <>
            {label}
            {n ? <span className="badge">{n}</span> : null}
          </>,
        ])}
      >
        {tab === "changes" && <ChangesTab slug={slug} st={st} sync={sync} refresh={refresh} onAddRemote={() => setTab("stash")} onCreateBranch={() => void newBranch("Create a branch here")} />}
        {tab === "history" && refs && <HistoryTab slug={slug} refs={refs} refresh={refresh} initialRef={historyRef} />}
        {tab === "branches" && refs && (
          <BranchesTab
            slug={slug}
            refs={refs}
            refresh={refresh}
            onHistory={(ref) => (setHistoryRef(ref), setTab("history"))}
            onCompare={(b, h) => (setCompare({ base: b, head: h }), setTab("compare"))}
            onPullRequest={(head) => openNewPr({ head })}
          />
        )}
        {tab === "compare" && refs && <CompareTab slug={slug} refs={refs} initial={compare} onPullRequest={(head, b) => openNewPr({ head, base: b })} />}
        {tab === "stash" && refs && <StashTagsTab slug={slug} refs={refs} refresh={refresh} />}
        {!refs && tab !== "changes" && <Loading what="branches and history" />}
      </ScmTabs>
    </div>
  );
}
