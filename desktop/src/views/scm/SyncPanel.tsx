import { useState } from "react";
import { timeAgo } from "@/lib/format";
import { fetchNow, primarySync, pullNow, pushNow, type SyncState, syncKind, syncWords, useScmBusy } from "@/lib/gitsync";
import type { CommitInfo } from "@/lib/scm";

export function SyncSummary({ s, onClick }: { s: SyncState; onClick?: () => void }) {
  const w = syncWords(s);
  if (!w.word) return null;
  const text = `${w.symbol} ${w.word}`;
  if (!onClick)
    return (
      <span className="sync-summary" title={w.detail}>
        {text}
      </span>
    );
  return (
    <button type="button" className="sync-summary" title={w.detail} onClick={onClick}>
      {text}
    </button>
  );
}

export function CommitRows({ commits, total, empty }: { commits: CommitInfo[]; total: number; empty: string }) {
  if (!commits.length) return <div className="muted commit-rows-empty">{empty}</div>;
  return (
    <div className="commit-rows">
      {commits.map((c) => (
        <div key={c.sha} className="commit-line">
          <span className="mono commit-sha">{c.short}</span>
          <span className="truncate grow" title={c.subject}>
            {c.subject}
          </span>
          <span className="muted truncate commit-who">{c.author}</span>
          <span className="muted commit-when">{timeAgo(c.date)}</span>
        </div>
      ))}
      {total > commits.length && <div className="muted commit-more">and {total - commits.length} more</div>}
    </div>
  );
}

export interface SyncHooks {
  onAddRemote?: () => void;
  onCreateBranch?: () => void;
}

export async function runPrimary(slug: string, s: SyncState, hooks: SyncHooks = {}): Promise<void> {
  const p = primarySync(s);
  if (!p) return;
  if (p.action === "push" || p.action === "publish") await pushNow(slug);
  else if (p.action === "pull") await pullNow(slug);
  else if (p.action === "add-remote") hooks.onAddRemote?.();
  else hooks.onCreateBranch?.();
}

const LISTABLE = ["ahead", "behind", "diverged", "unpublished", "gone"];

export function SyncBanner({ slug, s, onAddRemote, onCreateBranch, always }: { slug: string; s: SyncState; onAddRemote?: () => void; onCreateBranch?: () => void; always?: boolean }) {
  const op = useScmBusy((b) => b.op);
  const [open, setOpen] = useState(false);
  const kind = syncKind(s);
  if (kind === "none" || (!always && (kind === "clean" || kind === "unborn"))) return null;
  const w = syncWords(s);
  const primary = primarySync(s);
  const listable = LISTABLE.includes(kind) && (s.ahead > 0 || s.behind > 0);
  let label = primary?.label ?? "";
  if (primary?.action === "pull" && op === "pull") label = "Pulling…";
  else if (primary?.action === "push" && op === "push") label = "Pushing…";
  else if (primary?.action === "publish" && op === "push") label = "Publishing…";
  return (
    <div className={`sync-banner ${kind}`}>
      <div className="sync-text">
        <span className="sync-symbol" aria-hidden="true">
          {w.symbol}
        </span>
        <span className="selectable">{w.detail}</span>
      </div>
      <div className="row sync-actions">
        {primary && (
          <button className="btn primary sm" disabled={!!op} onClick={() => void runPrimary(slug, s, { onAddRemote, onCreateBranch })}>
            {label}
          </button>
        )}
        {(kind === "behind" || kind === "diverged") && (
          <button className="btn sm" disabled={!!op} onClick={() => void fetchNow(slug)}>
            {op === "fetch" ? "Fetching…" : "Fetch"}
          </button>
        )}
        {listable && (
          <button className="btn ghost sm" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide commits" : "Show commits"}
          </button>
        )}
      </div>
      {listable && open && (
        <div className="sync-lists">
          {s.ahead > 0 && (
            <div>
              <div className="sync-list-title">Will be pushed ({s.ahead})</div>
              <CommitRows commits={s.outgoing} total={s.ahead} empty="Nothing to push." />
            </div>
          )}
          {s.behind > 0 && (
            <div>
              <div className="sync-list-title">Will be pulled ({s.behind})</div>
              <CommitRows commits={s.incoming} total={s.behind} empty="Nothing to pull." />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
