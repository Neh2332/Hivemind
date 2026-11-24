import { Copy, GitBranch, GitCommitHorizontal, MoreHorizontal, Tag } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Menu } from "@/components/Menu";
import { SplitView } from "@/components/SplitView";
import { confirm, prompt } from "@/lib/dialogs";
import { timeAgo } from "@/lib/format";
import { type CommitInfo, gitAct, loadCommitDiff, type Refs, useCommit, useHistory } from "@/lib/scm";
import { toast } from "@/lib/toast";
import { FileDiffBrowser } from "./FileDiffBrowser";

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

export function CommitList({ commits, selected, onSelect }: { commits: CommitInfo[]; selected: string | null; onSelect: (sha: string) => void }) {
  return (
    <>
      {commits.map((c) => (
        <div key={c.sha} className={`commit-row ${selected === c.sha ? "active" : ""}`} onClick={() => onSelect(c.sha)}>
          <span className={`commit-dot ${c.parents.length > 1 ? "merge" : ""}`} />
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="truncate">
              {c.subject}
              <RefChips refs={c.refs} />
            </div>
            <div className="muted truncate" style={{ fontSize: 11 }}>
              <span className="mono">{c.short}</span> · {c.author} · {c.relative}
            </div>
          </div>
        </div>
      ))}
    </>
  );
}

export function CommitPanel({ slug, sha, refresh }: { slug: string; sha: string; refresh: () => void }) {
  const { data: c } = useCommit(slug, sha);
  if (!c) return <div className="empty"><div className="spinner" /></div>;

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
      <div className="toolbar" style={{ alignItems: "flex-start" }}>
        <GitCommitHorizontal size={16} style={{ marginTop: 2, color: "var(--honey-text)" }} />
        <div className="grow" style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 650 }} className="selectable">
            {c.subject}
            <RefChips refs={c.refs} />
          </div>
          {c.body && c.body.trim() !== c.subject.trim() && (
            <pre className="selectable" style={{ margin: "6px 0 0", font: "inherit", whiteSpace: "pre-wrap", color: "var(--text-2)" }}>
              {c.body.split("\n").slice(1).join("\n").trim()}
            </pre>
          )}
          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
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
      <div className="split-side" style={{ display: "flex", flexDirection: "column" }}>
        <div className="toolbar" style={{ flexDirection: "column", alignItems: "stretch" }}>
          <select className="select" value={ref} onChange={(e) => (setRef(e.target.value), setSha(null))} title="Branch or tag">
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
          <input className="input" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter by message, author or id" />
        </div>
        <div style={{ flex: 1, overflow: "auto" }}>
          {isLoading && <div className="spinner" style={{ margin: 16 }} />}
          <CommitList commits={shown} selected={sha} onSelect={setSha} />
          {!isLoading && shown.length === 0 && <div className="muted pad">No commits.</div>}
        </div>
      </div>
      <div className="split-main">{sha ? <CommitPanel key={sha} slug={slug} sha={sha} refresh={refresh} /> : <div className="empty">Pick a commit.</div>}</div>
    </SplitView>
  );
}
