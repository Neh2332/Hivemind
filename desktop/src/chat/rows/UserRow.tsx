import { memo } from "react";
import type { ChatItem } from "../types";

export const UserRow = memo(function UserRow({ item }: { item: ChatItem }) {
  return (
    <div className="chat-row chat-user">
      <span className="sr-only">You: </span>
      <div className="chat-user-text selectable">{item.text}</div>
    </div>
  );
});
