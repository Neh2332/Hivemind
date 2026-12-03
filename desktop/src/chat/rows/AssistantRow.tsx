import { memo, useMemo } from "react";
import { splitMarkdownBlocks } from "../markdownBlocks";
import { useChatText } from "../store";
import type { ChatItem } from "../types";
import { MarkdownBlock } from "./MarkdownBlock";

export const AssistantRow = memo(function AssistantRow({ slug, item }: { slug: string; item: ChatItem }) {
  const text = useChatText((s) => s.text[slug]?.[item.id]) ?? "";
  const blocks = useMemo(() => splitMarkdownBlocks(text), [text]);
  if (!text.trim()) return null;
  return (
    <div className="chat-row chat-assistant selectable">
      <span className="sr-only">Claude: </span>
      {blocks.map((block, i) => (
        <MarkdownBlock key={i} text={block} />
      ))}
    </div>
  );
});
