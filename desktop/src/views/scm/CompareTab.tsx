import { ArrowLeftRight, GitPullRequest } from "lucide-react";
import { useEffect, useState } from "react";
import { loadCompareDiff, type Refs, useCompare } from "@/lib/scm";
import { CommitList } from "./HistoryTab";
import { FileDiffBrowser } from "./FileDiffBrowser";

function RefSelect({ refs, value, onChange, label }: { refs: Refs; value: string; onChange: (v: string) => void; label: string }) {
  return (
    <label className="row" style={{ gap: 6 }}>
      <span className="muted">{label}</span>
      <select className="select" style={{ width: 230 }} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Pick a branch</option>
        <optgroup label="Branches">
          {refs.branches.filter((b) => !b.remote).map((b) => (
            <option key={b.name} value={b.name}>
              {b.name}
            </option>
          ))}
        </optgroup>
        <optgroup label="Remote branches">
          {refs.branches.filter((b) => b.remote).map((b) => (
            <option key={b.name} value={b.name}>
              {b.name}
            </option>
          ))}
        </optgroup>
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
    </label>
  );
}

export function CompareTab({ slug, refs, initial, onPullRequest }: { slug: string; refs: Refs; initial?: { base: string; head: string }; onPullRequest: (head: string, base: string) => void }) {
  const [base, setBase] = useState(initial?.base ?? (refs.branches.find((b) => b.name === "main" || b.name === "master")?.name ?? ""));
  const [head, setHead] = useState(initial?.head ?? refs.current);
  const [showCommits, setShowCommits] = useState(true);
  useEffect(() => {
    if (initial) {
      setBase(initial.base);
      setHead(initial.head);
    }
  }, [initial]);
  const { data, isFetching } = useCompare(slug, base, head);

  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
      <div className="toolbar">
        <RefSelect refs={refs} value={base} onChange={setBase} label="Base" />
        <button className="btn ghost icon" onClick={() => (setBase(head), setHead(base))} title="Swap">
          <ArrowLeftRight size={14} />
        </button>
        <RefSelect refs={refs} value={head} onChange={setHead} label="Compare" />
        {isFetching && <div className="spinner" />}
        <div className="grow" />
        {data && !data.error && (
          <span className="muted">
            {data.ahead} commit{data.ahead === 1 ? "" : "s"} ahead, {data.behind} behind
          </span>
        )}
        {head && base && !head.includes("/") && head !== base && (
          <button className="btn primary" onClick={() => onPullRequest(head, base)}>
            <GitPullRequest size={14} /> Open pull request
          </button>
        )}
      </div>
      {!base || !head || base === head ? (
        <div className="empty">Pick two different branches to see what changed between them.</div>
      ) : data?.error ? (
        <div className="empty">{data.error}</div>
      ) : data ? (
        <>
          {data.commits.length > 0 && (
            <div style={{ borderBottom: "1px solid var(--border)", maxHeight: showCommits ? 220 : 34, overflow: "auto" }}>
              <button className="btn ghost sm" style={{ margin: "4px 8px" }} onClick={() => setShowCommits(!showCommits)}>
                {showCommits ? "Hide" : "Show"} {data.commits.length} commit{data.commits.length === 1 ? "" : "s"}
              </button>
              {showCommits && <CommitList commits={data.commits} selected={null} onSelect={() => undefined} />}
            </div>
          )}
          <FileDiffBrowser files={data.files} queryKey={["compare-diff", slug, base, head]} load={(path) => loadCompareDiff(slug, base, head, path)} empty="No file differences." />
        </>
      ) : null}
    </div>
  );
}
