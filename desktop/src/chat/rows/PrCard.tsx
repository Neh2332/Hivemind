import { ExternalLink, GitBranch } from "lucide-react";
import { openExternal } from "@/lib/open";
import type { PrInfo } from "../derive";

export function PrCard({ pr }: { pr: PrInfo }) {
  const branch = pr.head && pr.base ? `${pr.head} → ${pr.base}` : pr.base ? `into ${pr.base}` : pr.head;
  const sub = [branch, `#${pr.number}`].filter(Boolean).join(" · ");
  return (
    <button type="button" className="chat-row chat-pr" title={pr.url} onClick={() => void openExternal(pr.url)}>
      <span className="chat-pr-icon" aria-hidden="true">
        <GitBranch size={18} />
      </span>
      <span className="chat-pr-text">
        <span className="sr-only">Open pull request #{pr.number} on GitHub: </span>
        <span className="chat-pr-title">{pr.title ?? `Pull request #${pr.number}`}</span>
        <span className="chat-pr-sub">{sub}</span>
      </span>
      <span className="chat-pr-pill">Opened</span>
      <ExternalLink size={14} aria-hidden="true" />
    </button>
  );
}
