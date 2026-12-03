import { memo } from "react";
import { AttachmentThumb, attachmentLabel, isImageName } from "../Thumb";
import type { ChatItem } from "../types";

export const UserRow = memo(function UserRow({ slug, item }: { slug: string; item: ChatItem }) {
  const files = item.attachments ?? [];
  return (
    <div className="chat-row chat-user">
      <span className="sr-only">You: </span>
      <div className="chat-user-text selectable">{item.text}</div>
      {files.length > 0 && (
        <ul className="chat-user-files" aria-label="Attachments">
          {files.map((name) => (
            <li key={name}>{isImageName(name) ? <AttachmentThumb slug={slug} name={name} large /> : <span className="chat-user-file selectable">{attachmentLabel(name)}</span>}</li>
          ))}
        </ul>
      )}
    </div>
  );
});
