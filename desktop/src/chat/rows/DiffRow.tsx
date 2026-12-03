import { memo, useId, useState } from "react";
import { useFilesNav } from "@/lib/filesNav";
import { Button, DiffHunk } from "@/ui";
import { hunkRange, hunksOf, hunkStat, relPath, toDiffLines } from "../derive";
import { useChatEnv } from "../env";
import type { ChatItem } from "../types";

const OPEN_LINES = 40;

export const HunkList = memo(function HunkList({ item }: { item: ChatItem }) {
  const hunks = hunksOf(item);
  if (!hunks.length) return <div className="muted pad">Created, too large to show</div>;
  return (
    <div className="chat-hunks">
      {hunks.map((h, i) => (
        <DiffHunk key={i} range={hunkRange(h)} lines={toDiffLines(h)} />
      ))}
    </div>
  );
});

export const DiffRow = memo(function DiffRow({ item }: { item: ChatItem }) {
  const { root, openChanges } = useChatEnv();
  const hunks = hunksOf(item);
  const stat = hunkStat(hunks);
  const path = item.tool?.path ?? "";
  const rel = relPath(path, root);
  const [open, setOpen] = useState(() => hunks.reduce((n, h) => n + h.lines.length, 0) <= OPEN_LINES);
  const panel = useId();
  return (
    <section className="chat-row chat-diff" aria-label={`Changes to ${rel}`} data-chat-item={item.id}>
      <div className="chat-diff-head">
        <button type="button" className="chat-filelink" title="Show in Changes" onClick={() => openChanges(path)}>
          {rel}
        </button>
        {item.tool?.created && <span className="chat-diff-tag">Created</span>}
        <span className="chat-diff-stat">
          <span className="chat-diff-add">+{stat.add}</span> <span className="chat-diff-del">-{stat.del}</span>
        </span>
        <span className="grow" />
        <Button size="sm" onClick={() => useFilesNav.getState().open(rel, null)} aria-label={`Open ${rel} in Files`}>
          Open
        </Button>
        <Button size="sm" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)} aria-label={`${open ? "Hide" : "Show"} changes to ${rel}`}>
          {open ? "Hide" : "Show"}
        </Button>
      </div>
      <div id={panel} hidden={!open}>
        {open && <HunkList item={item} />}
      </div>
    </section>
  );
});
