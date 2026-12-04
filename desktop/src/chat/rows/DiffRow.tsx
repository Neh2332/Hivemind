import { memo, useId, useState } from "react";
import { useFilesNav } from "@/lib/filesNav";
import { Button, DiffHunk } from "@/ui";
import { hunkRange, hunksOf, hunkStat, relPath, toDiffLines } from "../derive";
import { useChatEnv } from "../env";
import type { ChatItem } from "../types";

const SHOWN = 12;

export const HunkList = memo(function HunkList({ item, limit }: { item: ChatItem; limit?: number }) {
  const hunks = hunksOf(item);
  if (!hunks.length) return <div className="muted pad">Created, too large to show</div>;
  let left = limit ?? Infinity;
  return (
    <div className="chat-hunks">
      {hunks.map((h, i) => {
        if (left <= 0) return null;
        const lines = h.lines.slice(0, left);
        left -= lines.length;
        return <DiffHunk key={i} range={hunkRange(h)} lines={toDiffLines({ ...h, lines })} />;
      })}
    </div>
  );
});

export const DiffRow = memo(function DiffRow({ item }: { item: ChatItem }) {
  const { root, openChanges } = useChatEnv();
  const hunks = hunksOf(item);
  const stat = hunkStat(hunks);
  const total = hunks.reduce((n, h) => n + h.lines.length, 0);
  const path = item.tool?.path ?? "";
  const rel = relPath(path, root);
  const [all, setAll] = useState(false);
  const panel = useId();
  return (
    <section className="chat-row chat-diff" aria-label={`Changes to ${rel}`} data-chat-item={item.id}>
      <div className="chat-diff-head">
        <button type="button" className="chat-diff-path" aria-label={`Open ${rel} in Files`} onClick={() => useFilesNav.getState().open(rel, null)}>
          {rel}
        </button>
        {item.tool?.created && <span className="chat-diff-tag">Created</span>}
        <span className="chat-diff-add">+{stat.add}</span>
        <span className="chat-diff-del">−{stat.del}</span>
        <Button size="sm" className="chat-diff-review" onClick={() => openChanges(path)}>
          Open in Review
        </Button>
      </div>
      <div id={panel}>
        <HunkList item={item} limit={all ? undefined : SHOWN} />
      </div>
      {total > SHOWN && (
        <button type="button" className="chat-diff-more" aria-expanded={all} aria-controls={panel} onClick={() => setAll(!all)}>
          {all ? "Show fewer lines" : `Show all ${total} lines`}
        </button>
      )}
    </section>
  );
});
