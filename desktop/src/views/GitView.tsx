import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, CloudDownload, RefreshCw, Sparkles } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import { emit } from "@/lib/bus";
import { confirm, prompt, useDialogs } from "@/lib/dialogs";
import { GIT_KEYS } from "@/lib/queries";
import { gitAct, gitBase, useRefs } from "@/lib/scm";
import { errorText } from "@/lib/toast";
import { useApp } from "@/store";
import { BranchesTab } from "./scm/BranchesTab";
import { ChangesTab, type GitStatus } from "./scm/ChangesTab";
import { CompareTab } from "./scm/CompareTab";
import { HistoryTab } from "./scm/HistoryTab";
import { StashTagsTab } from "./scm/StashTagsTab";
import "./GitView.css";
import "./scm/scm.css";

type Tab = "changes" | "history" | "branches" | "compare" | "stash";

export function GitView() {
  const slug = useApp((s) => s.slug)!;
  const base = gitBase(slug);
  const qc = useQueryClient();
  const openNewPr = useDialogs((s) => s.openNewPr);
  const [tab, setTab] = useState<Tab>("changes");
  const [historyRef, setHistoryRef] = useState<string | undefined>();
  const [compare, setCompare] = useState<{ base: string; head: string } | undefined>();
  const [busy, setBusy] = useState<string | null>(null);

  const { data: st, refetch, error } = useQuery({ queryKey: ["git", slug], queryFn: () => api().get<GitStatus>(`${base}/status`), refetchInterval: 4000 });
  const { data: refs } = useRefs(slug);

  const refresh = () => {
    void refetch();
    for (const k of GIT_KEYS.filter((k) => k !== "git")) void qc.invalidateQueries({ queryKey: [k, slug] });
  };

  const remote = async (op: "fetch" | "pull" | "push" | "sync", body: unknown = {}) => {
    setBusy(op);
    await gitAct(slug, `/remote/${op}`, body);
    setBusy(null);
    refresh();
  };

  if (!st && error)
    return (
      <div className="empty">
        <h2>Couldn't read the repository</h2>
        <p className="selectable">{errorText(error)}</p>
        <button className="btn primary" onClick={() => void refetch()}>
          Try again
        </button>
      </div>
    );
  if (!st) return <div className="empty"><div className="spinner" /></div>;
  if (!st.available) return <div className="empty"><h2>Git isn't installed</h2><p>Install Git for Windows to use source control here.</p></div>;
  if (!st.is_repo)
    return (
      <div className="empty">
        <h2>Not a git repository</h2>
        <p>Start tracking this workspace with git to commit, branch and open pull requests from here.</p>
        <button className="btn primary" onClick={() => emit("terminal:send", { text: "Initialize a git repository here with a sensible .gitignore and make the first commit." })}>
          <Sparkles size={14} /> Ask Claude to set it up
        </button>
      </div>
    );

  const tabs: [Tab, string, number?][] = [
    ["changes", "Changes", st.changes.length],
    ["history", "History"],
    ["branches", "Branches", refs?.branches.filter((b) => !b.remote).length],
    ["compare", "Compare"],
    ["stash", "Stashes, tags and remotes", refs?.stashes.length],
  ];

  return (
    <div className="view">
      <div className="view-header">
        <h1>Source control</h1>
        <select
          className="select"
          style={{ width: 230, height: 28 }}
          value={st.detached ? "__detached__" : st.branch}
          onChange={async (e) => {
            const name = e.target.value;
            if (name === "__new__") {
              const n = await prompt({ title: `New branch from ${st.branch || "HEAD"}`, confirmLabel: "Create and switch", input: { label: "Branch name", placeholder: "feature/settings-page" } });
              if (n) {
                await gitAct(slug, "/branch", { name: n, switch: true });
                refresh();
              }
              return;
            }
            if (st.changes.length && !(await confirm({ title: `Switch to ${name}?`, body: "You have uncommitted changes. Git carries them over when it can, and refuses if they'd be overwritten.", confirmLabel: "Switch" })))
              return;
            await gitAct(slug, "/checkout", { name }, `Switched to ${name}.`);
            refresh();
          }}
          title="Switch branch"
        >
          {st.detached && <option value="__detached__">detached HEAD</option>}
          {(refs?.branches ?? [])
            .filter((b) => !b.remote)
            .map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
          {!refs && st.branch && <option value={st.branch}>{st.branch}</option>}
          <option value="__new__">+ New branch…</option>
        </select>
        {st.upstream ? (
          <span className="muted row" style={{ gap: 6 }} title={`Tracking ${st.upstream}`}>
            <ArrowUp size={12} /> {st.ahead} <ArrowDown size={12} /> {st.behind}
          </span>
        ) : (
          st.branch && st.remotes.length > 0 && <span className="badge">not published</span>
        )}
        <div className="grow" />
        <button className="btn ghost icon" onClick={refresh} title="Refresh">
          <RefreshCw size={14} />
        </button>
        <button className="btn" disabled={!!busy || !st.remotes.length} onClick={() => void remote("fetch")} title="Download new commits and branches without changing your files">
          <CloudDownload size={14} /> {busy === "fetch" ? "Fetching…" : "Fetch"}
        </button>
        <button className="btn" disabled={!!busy || !st.upstream} onClick={() => void remote("pull")} title="Fetch and merge the tracked branch">
          <ArrowDown size={14} /> {busy === "pull" ? "Pulling…" : "Pull"}
        </button>
        <button
          className={`btn ${st.ahead > 0 || (!st.upstream && st.remotes.length) ? "primary" : ""}`}
          disabled={!!busy || !st.remotes.length || st.detached}
          onClick={() => void remote("push")}
          title={st.upstream ? `Push to ${st.upstream}` : "Publish this branch to the remote"}
        >
          <ArrowUp size={14} /> {busy === "push" ? "Pushing…" : st.upstream ? "Push" : "Publish"}
        </button>
        <button className="btn" disabled={!!busy || st.detached || !refs?.remotes.length} onClick={() => openNewPr({ head: st.branch })} title="Open a pull request for this branch">
          New pull request
        </button>
      </div>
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
      <div className="scm-tabs">
        {tabs.map(([key, label, n]) => (
          <button key={key} className={tab === key ? "active" : ""} onClick={() => setTab(key)}>
            {label}
            {n ? <span className="badge">{n}</span> : null}
          </button>
        ))}
      </div>
      <div className="scm-body">
        {tab === "changes" && <ChangesTab slug={slug} st={st} refresh={refresh} />}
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
        {!refs && tab !== "changes" && <div className="empty"><div className="spinner" /></div>}
      </div>
    </div>
  );
}
