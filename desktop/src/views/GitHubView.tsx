import { PageHeader } from "@/components/shell/PageHeader";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, GitPullRequest, Plus, RefreshCw, RotateCw, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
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
import { LinkGitHub } from "./scm/LinkGitHub";
import { PrBadges, PullDetail } from "./scm/PullDetail";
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

const TONE: Record<string, string> = { passed: "success", failed: "danger", running: "accent", queued: "info", cancelled: "", "timed out": "danger" };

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
      <div className="split-side" style={{ display: "flex", flexDirection: "column" }}>
        <div className="toolbar">
          <select className="select" style={{ width: 110 }} value={state} onChange={(e) => (setState(e.target.value), setSel(null))}>
            <option value="open">Open</option>
            <option value="merged">Merged</option>
            <option value="closed">Closed</option>
            <option value="all">All</option>
          </select>
          <input className="input grow" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" />
          <button className="btn ghost icon" onClick={() => void refetch()} title="Refresh" disabled={isFetching}>
            <RefreshCw size={14} />
          </button>
        </div>
        <div style={{ flex: 1, overflow: "auto" }}>
          {listError && (
            <div className="pr-error">
              <pre className="selectable">{listError}</pre>
              <button className="btn" onClick={() => void refetch()} disabled={isFetching}>
                Try again
              </button>
            </div>
          )}
          {pulls.map((p) => (
            <div key={p.number} className={`commit-row ${sel === p.number ? "active" : ""}`} onClick={() => setSel(p.number)}>
              <GitPullRequest size={14} style={{ marginTop: 3, color: p.state === "open" ? "var(--success)" : p.state === "merged" ? "#a371f7" : "var(--danger)" }} />
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="truncate">{p.title}</div>
                <div className="muted truncate" style={{ fontSize: 11 }}>
                  #{p.number} · @{p.author} · {p.cross_repo && p.head_owner ? `${p.head_owner}:` : ""}{p.head} → {p.base} · {timeAgo(p.updated)}
                </div>
                <div style={{ marginTop: 4 }}>
                  <PrBadges words={prWords(p, account?.user)} />
                </div>
              </div>
            </div>
          ))}
          {data && !listError && pulls.length === 0 && (
            <div className="empty">
              <span>No {state === "all" ? "" : state} pull requests.</span>
              <button className="btn primary" onClick={() => openNewPr({})}>
                <Plus size={14} /> New pull request
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="split-main">{sel !== null ? <PullDetail key={sel} slug={slug} number={sel} url={selRow?.url} onChanged={() => void refetch()} /> : <div className="empty">Pick a pull request.</div>}</div>
    </SplitView>
  );
}

function ActionsTab({ slug }: { slug: string }) {
  const base = ghBase(slug);
  const [sel, setSel] = useState<number | null>(null);
  const { data, refetch, isFetching } = useQuery({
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
      <div className="split-side" style={{ display: "flex", flexDirection: "column" }}>
        <div className="toolbar">
          <span className="grow muted">Workflow runs</span>
          <button className="btn ghost icon" onClick={() => void refetch()} disabled={isFetching} title="Refresh">
            <RefreshCw size={14} />
          </button>
        </div>
        <div style={{ flex: 1, overflow: "auto" }}>
          {data?.error && <div className="muted pad">{data.error}</div>}
          {data?.runs.map((r) => (
            <div key={r.id} className={`commit-row ${sel === r.id ? "active" : ""}`} onClick={() => setSel(r.id)}>
              <span className={`badge ${TONE[r.state] ?? ""}`}>{r.state}</span>
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="truncate">{r.title}</div>
                <div className="muted truncate" style={{ fontSize: 11 }}>
                  {r.workflow} · {r.branch} · {r.event} · {timeAgo(r.created)}
                </div>
              </div>
            </div>
          ))}
          {data && !data.error && data.runs.length === 0 && <div className="muted pad">No workflow runs for this repository.</div>}
        </div>
      </div>
      <div className="split-main" style={{ overflow: "auto", padding: 16 }}>
        {!current ? (
          <div className="empty">Pick a run.</div>
        ) : (
          <div className="col" style={{ gap: 12 }}>
            <div className="row">
              <b className="grow">{current.title}</b>
              <button className="btn" onClick={() => void openExternal(current.url)}>
                <ExternalLink size={14} /> Open on GitHub
              </button>
              {current.state === "failed" && (
                <>
                  <button className="btn" onClick={() => void run(() => api().post(`${base}/runs/${current.id}/rerun`), { invalidate: keysFor(slug, "gh-runs", "gh-jobs") })}>
                    <RotateCw size={14} /> Re-run failed jobs
                  </button>
                  <button
                    className="btn primary"
                    onClick={() => emit("terminal:send", { text: `GitHub Actions run ${current.id} (${current.workflow}) failed on ${current.branch}. Use gh to read the failed log, find the cause and fix it.`, submit: true })}
                  >
                    <Sparkles size={14} /> Ask Claude to fix
                  </button>
                </>
              )}
            </div>
            {jobs?.jobs.map((j) => (
              <div key={j.name} className="card pad">
                <div className="row">
                  <b className="grow">{j.name}</b>
                  <span className={`badge ${j.conclusion === "success" ? "success" : j.conclusion === "failure" ? "danger" : "accent"}`}>{j.conclusion || j.status}</span>
                </div>
                <ul style={{ margin: "8px 0 0", paddingLeft: 18, color: "var(--text-2)" }}>
                  {j.steps.map(([name, st], i) => (
                    <li key={i} style={{ color: st === "failure" ? "var(--danger)" : undefined }}>
                      {name} <span className="muted">· {st}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            {log?.text && (
              <pre className="selectable mono card" style={{ margin: 0, padding: 12, fontSize: 11, whiteSpace: "pre-wrap", maxHeight: 480, overflow: "auto" }}>
                {log.text}
              </pre>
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
  const { data: account } = useAccount();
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
            <button className="btn ghost sm" onClick={() => void openExternal(repo.repo!.url)} title="Open the repository on GitHub">
              {repo.repo.name} <ExternalLink size={12} />
            </button>
          )}
          {repo?.repo?.visibility && <span className="badge">{repo.repo.visibility.toLowerCase()}</span>}
          <div className="grow" />
          {account?.logged_in && <LinkGitHub slug={slug} compact />}
          {account?.logged_in && repo?.repo && (
            <button className="btn primary" onClick={() => openNewPr({})}>
              <Plus size={14} /> New pull request
            </button>
          )}
        </>
      }
    />
  );

  if (!account) return <div className="view">{header}<div className="empty"><div className="spinner" /></div></div>;

  if (!account.logged_in || !account.available) {
    return (
      <div className="view">
        {header}
        <div className="view-body" style={{ display: "flex", justifyContent: "center", paddingTop: 48 }}>
          <div className="card" style={{ padding: 24, width: 520, height: "fit-content" }}>
            <LinkGitHub slug={slug} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="view">
      {header}
      {repo && !repo.repo && (
        <div className="op-banner" style={{ color: "var(--text-2)", background: "var(--surface-2)" }}>
          <span className="grow">{repo.error || "This workspace isn't connected to a GitHub repository."}</span>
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
      )}
      <div className="scm-tabs">
        <button className={tab === "pulls" ? "active" : ""} onClick={() => setTab("pulls")}>
          <GitPullRequest size={13} /> Pull requests
        </button>
        <button className={tab === "actions" ? "active" : ""} onClick={() => setTab("actions")}>
          Actions
        </button>
      </div>
      <div className="scm-body">{tab === "pulls" ? <PullsTab slug={slug} /> : <ActionsTab slug={slug} />}</div>
    </div>
  );
}
