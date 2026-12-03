import { memo, useId, useState } from "react";
import { Button } from "@/ui";
import { useChatText } from "../store";
import type { ChatItem } from "../types";

export const ReasoningRow = memo(function ReasoningRow({ slug, item }: { slug: string; item: ChatItem }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const text = useChatText((s) => s.text[slug]?.[item.id]) ?? "";
  if (!text.trim() && !item.streaming) return null;
  return (
    <div className="chat-row chat-reasoning" data-chat-item={item.id}>
      <Button size="sm" className="chat-fold" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
        <span aria-hidden="true">{open ? "▾" : "▸"}</span> {item.streaming ? "Thinking…" : "Thinking"}
      </Button>
      <div id={panel} hidden={!open} className="chat-reasoning-text selectable">
        {open ? text : null}
      </div>
    </div>
  );
});
