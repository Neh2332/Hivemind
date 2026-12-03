import { Check, Copy } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/ui";
import { copyText } from "../copy";
import { splitMarkdownBlocks } from "../markdownBlocks";
import { useChatText } from "../store";
import type { ChatItem } from "../types";
import { MarkdownBlock } from "./MarkdownBlock";

const COPIED_MS = 1500;

export const AssistantRow = memo(function AssistantRow({ slug, item }: { slug: string; item: ChatItem }) {
  const text = useChatText((s) => s.text[slug]?.[item.id]) ?? "";
  const blocks = useMemo(() => splitMarkdownBlocks(text), [text]);
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  if (!text.trim()) return null;
  const copy = async () => {
    if (!(await copyText(text))) return;
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), COPIED_MS);
  };
  return (
    <div className="chat-row chat-assistant selectable">
      <span className="sr-only">Claude: </span>
      {blocks.map((block, i) => (
        <MarkdownBlock key={i} text={block} />
      ))}
      {!item.streaming && (
        <div className="chat-row-tools">
          <Button size="sm" aria-label="Copy reply" title="Copy reply" onClick={() => void copy()}>
            {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          </Button>
        </div>
      )}
    </div>
  );
});
