import { Copy, GitBranch, GitCommitHorizontal, MoreHorizontal, Tag } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { Menu } from "@/components/Menu";
import { SplitView } from "@/components/SplitView";
import { confirm, prompt } from "@/lib/dialogs";
import { timeAgo } from "@/lib/format";
import { type CommitInfo, gitAct, loadCommitDiff, type Refs, useCommit, useHistory } from "@/lib/scm";
import { toast } from "@/lib/toast";
import { FileDiffBrowser } from "./FileDiffBrowser";
import { Loading } from "@/components/LoadState";
import { PickList } from "@/components/PickList";

export function RefChips({ refs }: { refs: string }) {
  if (!refs.trim()) return null;
  return (
    <>
      {refs.split(",").map((r) => {
        const t = r.trim().replace(/^HEAD -> /, "");
        if (!t || t === "HEAD") return null;
        const kind = t.startsWith("tag: ") ? "tag" : t.includes("/") && !t.startsWith("hivemind/") ? "remote" : "";
        return (
          <span key={t} className={`ref-chip ${kind}`}>
            {t.replace(/^tag: /, "")}
          </span>
        );
      })}
    </>
  );
}

function CommitLine({ c }: { c: CommitInfo }) {
  return (
    <>
      <span className={`commit-dot ${c.parents.length > 1 ? "merge" : ""}`} aria-hidden="true" />
      <span className="grow commit-text">
        <span className="truncate">
          {c.subject}
          <RefChips refs={c.refs} />
        </span>
        <span className="muted truncate commit-meta">
          <span className="mono">{c.short}</span> · {c.author} · {c.relative}
        </span>
      </span>
    </>
  );
}

export function CommitList({ commits, selected = null, onSelect, label = "Commits" }: { commits: CommitInfo[]; selected?: string | null; onSelect?: (sha: string) => void; label?: string }) {
  if (!commits.length) return null;
  if (!onSelect)
    return (
      <ul aria-label={label} className="pick-list">
        {commits.map((c) => (
          <li key={c.sha} className="commit-row">
            <CommitLine c={c} />
          </li>
        ))}
      </ul>
    );
  return (
    <PickList label={label}>
      {commits.map((c) => (
        <li key={c.sha}>
          <button type="button" className={`pick commit-row ${selected === c.sha ? "active" : ""}`} aria-current={selected === c.sha || undefined} onClick={() => onSelect(c.sha)}>
            <CommitLine c={c} />
          </button>
        </li>
      ))}
    </PickList>
  );
}

export function CommitPanel({ slug, sha, refresh }: { slug: string; sha: string; refresh: () => void }) {
  const { data: c } = useCommit(slug, sha);
  if (!c) return <Loading what="the commit" />;

  const act = async (path: string, body: unknown, success?: string) => {
    await gitAct(slug, path, body, success);
    refresh();
  };

  const items = [
    {
      label: "Create branch from this commit…",
      icon: <GitBranch size={13} />,
      onClick: async () => {
        const name = await prompt({ title: `New branch at ${c.short}`, confirmLabel: "Create and switch", input: { label: "Branch name" } });
        if (name) await act("/branch", { name, start: c.sha, switch: true });
      },
    },
    {
      label: "Tag this commit…",
      icon: <Tag size={13} />,
      onClick: async () => {
        const name = await prompt({ title: `Tag ${c.short}`, confirmLabel: "Create tag", input: { label: "Tag name", placeholder: "v1.2.0" } });
        if (name) await act("/tags", { name, sha: c.sha });
      },
    },
    { label: "Copy commit id", icon: <Copy size={13} />, onClick: () => void navigator.clipboard.writeText(c.sha).then(() => toast("info", "Copied", c.sha, 2000)) },
    { divider: true, label: "" },
    {
      label: "Cherry-pick onto the current branch",
      onClick: async () => {
        if (await confirm({ title: `Cherry-pick ${c.short}?`, body: c.subject, confirmLabel: "Cherry-pick" })) await act("/cherry-pick", { sha: c.sha });
      },
    },
    {
      label: "Revert this commit",
      onClick: async () => {
        if (await confirm({ title: `Revert ${c.short}?`, body: "Git makes a new commit that undoes it.", confirmLabel: "Revert" })) await act("/revert", { sha: c.sha });
      },
    },
    {
      label: "Check out this commit (detached)",
      onClick: async () => {
        if (await confirm({ title: `Check out ${c.short}?`, body: "You'll be on a detached HEAD. Create a branch before committing.", confirmLabel: "Check out" }))
          await act("/checkout-commit", { sha: c.sha });
      },
    },
    { divider: true, label: "" },
    {
      label: "Reset current branch here (keep changes)",
      onClick: async () => {
        if (await confirm({ title: `Reset to ${c.short}?`, body: "Commits after it are removed from the branch. Their changes stay in your working tree.", confirmLabel: "Reset", tone: "warning" }))
          await act("/reset", { sha: c.sha, mode: "mixed" });
      },
    },
    {
      label: "Hard reset current branch here…",
      danger: true,
      onClick: async () => {
        if (await confirm({ title: `Hard reset to ${c.short}?`, body: "Commits after it and every uncommitted change are thrown away. This can't be undone.", confirmLabel: "Hard reset", tone: "danger" }))
          await act("/reset", { sha: c.sha, mode: "hard" });
      },
    },
  ];

  return (
    <>
      <div className="toolbar commit-head">
        <GitCommitHorizontal size={16} className="commit-icon" />
        <div className="grow commit-text">
          <h2 className="selectable commit-subject">
            {c.subject}
            <RefChips refs={c.refs} />
          </h2>
          {c.body && c.body.trim() !== c.subject.trim() && <pre className="selectable commit-body">{c.body.split("\n").slice(1).join("\n").trim()}</pre>}
          <div className="muted commit-info">
            <span className="mono selectable">{c.sha.slice(0, 12)}</span> · {c.author} &lt;{c.email}&gt; · {new Date(c.date).toLocaleString()} ({timeAgo(c.date)})
            {c.parents.length > 1 && <span> · merge of {c.parents.map((p) => p.slice(0, 7)).join(" + ")}</span>}
          </div>
        </div>
        <Menu trigger={<MoreHorizontal size={15} />} items={items} title="Commit actions" />
      </div>
      <FileDiffBrowser files={c.files} queryKey={["commit-file-diff", slug, c.sha]} load={(path) => loadCommitDiff(slug, c.sha, path)} empty="This commit changes no files." />
    </>
  );
}

export function HistoryTab({ slug, refs, refresh, initialRef }: { slug: string; refs: Refs; refresh: () => void; initialRef?: string }) {
  const [ref, setRef] = useState(initialRef ?? "");
  const [sha, setSha] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const { data: commits, isLoading } = useHistory(slug, ref);
  useEffect(() => {
    if (initialRef) setRef(initialRef);
  }, [initialRef]);
  useEffect(() => {
    if (commits?.length && (!sha || !commits.some((c) => c.sha === sha))) setSha(commits[0].sha);
  }, [commits, sha]);
  const shown = useMemo(
    () => (commits ?? []).filter((c) => !filter || `${c.subject} ${c.author} ${c.sha}`.toLowerCase().includes(filter.toLowerCase())),
    [commits, filter],
  );

  const local = refs.branches.filter((b) => !b.remote);
  const remote = refs.branches.filter((b) => b.remote);

  return (
    <SplitView id="scm.history">
      <div className="split-side scm-side">
        <div className="toolbar scm-stack">
          <select className="select" aria-label="Branch or tag" value={ref} onChange={(e) => (setRef(e.target.value), setSha(null))} title="Branch or tag">
            <option value="">Current branch ({refs.current || "detached"})</option>
            <optgroup label="Branches">
              {local.map((b) => (
                <option key={b.name} value={b.name}>
                  {b.name}
                </option>
              ))}
            </optgroup>
            {remote.length > 0 && (
              <optgroup label="Remote branches">
                {remote.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name}
                  </option>
                ))}
              </optgroup>
            )}
            {refs.tags.length > 0 && (
              <optgroup label="Tags">
                {refs.tags.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <input className="input" aria-label="Filter commits" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter by message, author or id" />
        </div>
        <div className="scm-scroll">
          {isLoading && <Loading what="commits" />}
          <CommitList commits={shown} selected={sha} onSelect={setSha} />
          {!isLoading && shown.length === 0 && (filter ? <p className="scm-hint">No commit matches "{filter}".</p> : <EmptyState title="No commits" body="This branch has no commits yet. Commit your changes on the Changes tab." />)}
        </div>
      </div>
      <div className="split-main">{sha ? <CommitPanel key={sha} slug={slug} sha={sha} refresh={refresh} /> : <p className="scm-hint">Pick a commit to see what it changed.</p>}</div>
    </SplitView>
  );
}
