import { memo } from "react";
import type { ChatItem } from "../types";

const LEVEL = { info: ["●", "Notice"], warn: ["!", "Warning"], error: ["✕", "Error"] } as const;

export const NoticeRow = memo(function NoticeRow({ item }: { item: ChatItem }) {
  const level = item.level ?? "info";
  const [symbol, word] = LEVEL[level];
  return (
    <div className={`chat-row chat-notice is-${level}`}>
      <span aria-hidden="true">{symbol}</span> <span className="chat-notice-word">{word}:</span> <span className="selectable">{item.text}</span>
    </div>
  );
});
