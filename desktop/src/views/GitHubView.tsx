import { PageHeader } from "@/components/shell/PageHeader";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, GitPullRequest, Plus, RefreshCw, RotateCw, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { SplitView } from "@/components/SplitView";
import { api } from "@/lib/api";
import { emit } from "@/lib/bus";
import { useDialogs } from "@/lib/dialogs";
import { timeAgo } from "@/lib/format";
import { ghBase, prWords, useAccount, usePulls, useRepo, useScmNav } from "@/lib/scm";
import { openExternal } from "@/lib/open";
import { keysFor } from "@/lib/queries";
import { errorText, run } from "@/lib/toast";
import { reportContext } from "@/lib/toolkit";
import { useApp } from "@/store";
import { Card, StatusPill, type PillStatus } from "@/ui";
import { LinkGitHub } from "./scm/LinkGitHub";
import { PrBadges, pillOf, PullDetail } from "./scm/PullDetail";
import { Failed, Loading } from "@/components/LoadState";
import { PickList } from "@/components/PickList";
import { GitHubTabs, ScmTabs } from "./scm/ScmTabs";
import "./scm/pulls.css";
import "./scm/scm.css";

interface RunRow {
  id: number;
  title: string;
  workflow: string;
  branch: string;
  event: string;
  state: string;
  created: string;
  url: string;
}

const RUN_LOOK: Record<string, { symbol: string; word: string; tone: string }> = {
  passed: { symbol: "✓", word: "Passed", tone: "success" },
  failed: { symbol: "✕", word: "Failed", tone: "danger" },
  running: { symbol: "●", word: "Running", tone: "accent" },
  queued: { symbol: "○", word: "Queued", tone: "info" },
  cancelled: { symbol: "-", word: "Cancelled", tone: "" },
  "timed out": { symbol: "✕", word: "Timed out", tone: "danger" },
  skipped: { symbol: "-", word: "Skipped", tone: "" },
};

const JOB_STATE: Record<string, string> = { success: "passed", failure: "failed", in_progress: "running", queued: "queued", cancelled: "cancelled", timed_out: "timed out", skipped: "skipped" };

const STEP_WORD: Record<string, string> = { success: "passed", failure: "failed", in_progress: "running", queued: "queued", cancelled: "cancelled", skipped: "skipped" };

function RunState({ state }: { state: string }) {
  const look = RUN_LOOK[state] ?? { symbol: "•", word: state, tone: "" };
  const status: PillStatus = look.tone === "accent" ? "running" : look.tone === "info" || !look.tone ? "queued" : pillOf(look.tone);
  return (
    <StatusPill
      status={status}
      label={
        <>
          <span aria-hidden="true">{look.symbol}</span> {look.word}
        </>
      }
    />
  );
}

function PullsTab({ slug }: { slug: string }) {
  const [state, setState] = useState("open");
  const [sel, setSel] = useState<number | null>(null);
  const [filter, setFilter] = useState("");
  const { data, error, refetch, isFetching } = usePulls(slug, state);
  const { data: account } = useAccount();
  const nav = useScmNav((s) => s.pr);
  const openNewPr = useDialogs((s) => s.openNewPr);
  const pulls = (data?.pulls ?? []).filter((p) => !filter || `#${p.number} ${p.title} ${p.author} ${p.head}`.toLowerCase().includes(filter.toLowerCase()));
  const listError = data?.error || (error ? errorText(error) : "");
  useEffect(() => {
    if (pulls.length && sel === null) setSel(pulls[0].number);
  }, [pulls, sel]);
  useEffect(() => {
    if (nav !== null) {
      setSel(nav);
      useScmNav.getState().clear();
    }
  }, [nav]);
  const selRow = pulls.find((p) => p.number === sel);
  const selTitle = selRow?.title;
  useEffect(() => {
    if (sel !== null && selTitle !== undefined) reportContext(slug, "pr", `PR #${sel} ${selTitle}`);
  }, [slug, sel, selTitle]);

  return (
    <SplitView id="gh.pulls">
      <div className="split-side scm-side">
        <div className="toolbar">
          <select className="select pr-state" aria-label="Show pull requests" value={state} onChange={(e) => (setState(e.target.value), setSel(null))}>
            <option value="open">Open</option>
            <option value="merged">Merged</option>
            <option value="closed">Closed</option>
            <option value="all">All</option>
          </select>
          <input className="input grow" aria-label="Filter pull requests" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" />
          <button type="button" className="btn ghost icon" onClick={() => void refetch()} aria-label="Refresh pull requests" title="Refresh" disabled={isFetching}>
            <RefreshCw size={14} />
          </button>
        </div>
        <div className="scm-scroll">
          {!data && !error && <Loading what="pull requests" />}
          {listError && (
            <div className="pr-error" role="alert">
              <h2>Couldn't load the pull requests</h2>
              <pre className="selectable">{listError}</pre>
              <button type="button" className="btn" onClick={() => void refetch()} disabled={isFetching}>
                Try again
              </button>
            </div>
          )}
          {pulls.length > 0 && (
            <PickList label="Pull requests" className="pr-list">
              {pulls.map((p) => (
                <Card as="li" small key={p.number} variant={sel === p.number ? "selected" : "default"} className="pr-row-card">
                  <button type="button" className="pick pr-row" aria-current={sel === p.number || undefined} onClick={() => setSel(p.number)}>
                    <GitPullRequest size={14} className="pr-icon" />
                    <span className="grow commit-text">
                      <span className="truncate">{p.title}</span>
                      <span className="muted truncate commit-meta">
                        #{p.number} · @{p.author} · {p.cross_repo && p.head_owner ? `${p.head_owner}:` : ""}
                        {p.head} → {p.base} · {timeAgo(p.updated)}
                      </span>
                      <span className="pr-row-words">
                        <PrBadges words={prWords(p, account?.user)} />
                      </span>
                    </span>
                  </button>
                </Card>
              ))}
            </PickList>
          )}
          {data && !listError && pulls.length === 0 && (
            <EmptyState
              title={filter ? "No matching pull requests" : `No ${state === "all" ? "" : `${state} `}pull requests`}
              body={filter ? `Nothing matches "${filter}". Clear the filter or pick another state.` : "Open one from a branch to ask for review and merge it here."}
              action={{ label: "New pull request", onClick: () => openNewPr({}) }}
            />
          )}
        </div>
      </div>
      <div className="split-main">{sel !== null ? <PullDetail key={sel} slug={slug} number={sel} url={selRow?.url} onChanged={() => void refetch()} /> : <p className="scm-hint">Pick a pull request.</p>}</div>
    </SplitView>
  );
}

function ActionsTab({ slug }: { slug: string }) {
  const base = ghBase(slug);
  const [sel, setSel] = useState<number | null>(null);
  const { data, error, refetch, isFetching } = useQuery({
    queryKey: ["gh-runs", slug],
    queryFn: () => api().get<{ available: boolean; runs: RunRow[]; error: string }>(`${base}/runs`),
    refetchInterval: 30000,
  });
  const current = data?.runs.find((r) => r.id === sel) ?? null;
  const { data: jobs } = useQuery({
    queryKey: ["gh-jobs", slug, sel],
    queryFn: () => api().get<{ jobs: { name: string; status: string; conclusion: string; steps: [string, string][] }[] }>(`${base}/runs/${sel}/jobs`),
    enabled: !!sel,
  });
  const { data: log } = useQuery({
    queryKey: ["gh-log", slug, sel],
    queryFn: () => api().get<{ text: string }>(`${base}/runs/${sel}/log`),
    enabled: !!sel && current?.state === "failed",
  });

  return (
    <SplitView id="gh.runs">
      <div className="split-side scm-side">
        <div className="toolbar">
          <h2 className="grow muted runs-title">Workflow runs</h2>
          <button type="button" className="btn ghost icon" onClick={() => void refetch()} disabled={isFetching} aria-label="Refresh workflow runs" title="Refresh">
            <RefreshCw size={14} />
          </button>
        </div>
        {!data && !error && <Loading what="workflow runs" />}
        {!data && error && <Failed title="Couldn't load the workflow runs" detail={errorText(error)} onRetry={() => void refetch()} />}
        {data?.error && (
          <div className="pr-error" role="alert">
            <h2>Couldn't load the workflow runs</h2>
            <pre className="selectable">{data.error}</pre>
            <button type="button" className="btn" onClick={() => void refetch()} disabled={isFetching}>
              Try again
            </button>
          </div>
        )}
        {data && !data.error && data.runs.length === 0 && <EmptyState title="No workflow runs" body="When GitHub Actions runs a workflow for this repository, its runs show up here." />}
        {!!data?.runs.length && (
          <div className="scm-scroll" role="region" aria-label="Workflow runs" tabIndex={0} data-scroll-2d>
            <table className="table runs-table">
              <caption className="sr-only">Workflow runs</caption>
              <thead>
                <tr>
                  <th scope="col">Status</th>
                  <th scope="col">Run</th>
                  <th scope="col">Workflow</th>
                  <th scope="col">Branch</th>
                  <th scope="col">Event</th>
                  <th scope="col">Started</th>
                </tr>
              </thead>
              <tbody>
                {data.runs.map((r) => (
                  <tr key={r.id} className={sel === r.id ? "active" : ""}>
                    <td className="nowrap">
                      <RunState state={r.state} />
                    </td>
                    <td>
                      <button type="button" className="run-open" aria-current={sel === r.id || undefined} onClick={() => setSel(r.id)}>
                        {r.title}
                      </button>
                    </td>
                    <td className="muted">{r.workflow}</td>
                    <td className="mono">{r.branch}</td>
                    <td className="muted mono">{r.event}</td>
                    <td className="muted nowrap">{timeAgo(r.created)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className="split-main run-detail">
        {!current ? (
          <p className="scm-hint">Pick a run to see its jobs.</p>
        ) : (
          <div className="col run-body">
            <div className="row">
              <h2 className="grow run-title">{current.title}</h2>
              <button type="button" className="btn" onClick={() => void openExternal(current.url)}>
                <ExternalLink size={14} /> Open on GitHub
              </button>
              {current.state === "failed" && (
                <>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void run(() => api().post(`${base}/runs/${current.id}/rerun`), { success: "Re-running the failed jobs.", failed: "Couldn't re-run the jobs", invalidate: keysFor(slug, "gh-runs", "gh-jobs") })}
                  >
                    <RotateCw size={14} /> Re-run failed jobs
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => emit("terminal:send", { text: `GitHub Actions run ${current.id} (${current.workflow}) failed on ${current.branch}. Use gh to read the failed log, find the cause and fix it.`, submit: true })}
                  >
                    <Sparkles size={14} /> Ask Claude to fix
                  </button>
                </>
              )}
            </div>
            {jobs?.jobs.map((j) => (
              <Card as="section" key={j.name} aria-label={`Job ${j.name}`}>
                <div className="row">
                  <h3 className="grow job-name">{j.name}</h3>
                  <RunState state={JOB_STATE[j.conclusion || j.status] ?? (j.conclusion || j.status)} />
                </div>
                <ul className="job-steps">
                  {j.steps.map(([name, st], i) => (
                    <li key={i} className={st === "failure" ? "failed" : ""}>
                      {name} <span className="muted">· {STEP_WORD[st] ?? st}</span>
                    </li>
                  ))}
                </ul>
              </Card>
            ))}
            {log?.text && (
              <Card className="run-log" role="region" aria-label="Failed log" tabIndex={0} data-scroll-2d>
                <pre className="selectable mono">{log.text}</pre>
              </Card>
            )}
          </div>
        )}
      </div>
    </SplitView>
  );
}

export function GitHubView() {
  const slug = useApp((s) => s.slug)!;
  const qc = useQueryClient();
  const [tab, setTab] = useState<"pulls" | "actions">("pulls");
  const { data: account, error: accountError, refetch: refetchAccount } = useAccount();
  const { data: repo } = useRepo(slug);
  const openNewPr = useDialogs((s) => s.openNewPr);
  const navPr = useScmNav((s) => s.pr);
  useEffect(() => {
    if (navPr !== null) setTab("pulls");
  }, [navPr]);

  const header = (
    <PageHeader
      title="GitHub"
      actions={
        <>
          {repo?.repo && (
            <button type="button" className="btn ghost sm" onClick={() => void openExternal(repo.repo!.url)} title="Open the repository on GitHub">
              {repo.repo.name} <ExternalLink size={12} />
            </button>
          )}
          {repo?.repo?.visibility && <span className="badge">{repo.repo.visibility.toLowerCase()}</span>}
          {account?.logged_in && <LinkGitHub slug={slug} compact />}
          {account?.logged_in && repo?.repo && (
            <button type="button" className="btn primary" onClick={() => openNewPr({})}>
              <Plus size={14} /> New pull request
            </button>
          )}
        </>
      }
    />
  );

  if (!account)
    return (
      <div className="view">
        {header}
        <GitHubTabs value="github" />
        {accountError ? (
          <Failed title="Couldn't read your GitHub account" detail={errorText(accountError)} onRetry={() => void refetchAccount()} />
        ) : (
          <Loading what="your GitHub account" />
        )}
      </div>
    );

  if (!account.logged_in || !account.available) {
    return (
      <div className="view">
        {header}
        <GitHubTabs value="github" />
        <div className="view-body gh-link">
          <Card className="gh-link-card">
            <LinkGitHub slug={slug} />
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="view">
      {header}
      <GitHubTabs value="github" />
      {repo && !repo.repo && (
        <div className="op-banner gh-no-repo">
          <span className="grow">{repo.error || "This workspace isn't connected to a GitHub repository."}</span>
          <button
            type="button"
            className="btn sm"
            onClick={() => emit("terminal:send", { text: "Create a GitHub repository for this workspace with gh repo create (private), add it as origin and push the current branch.", submit: true })}
          >
            <Sparkles size={13} /> Ask Claude to create it
          </button>
          <button type="button" className="btn sm" onClick={() => void qc.invalidateQueries({ queryKey: ["gh-repo", slug] })}>
            Check again
          </button>
        </div>
      )}
      <ScmTabs
        label="GitHub"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: "pulls", label: "Pull requests" },
          { value: "actions", label: "Actions" },
        ]}
      >
        {tab === "pulls" ? <PullsTab slug={slug} /> : <ActionsTab slug={slug} />}
      </ScmTabs>
    </div>
  );
}
