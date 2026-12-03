import { errorText, toast } from "@/lib/toast";
import { Button } from "@/ui";
import { chatApi } from "./api";
import type { QueuedMessage } from "./types";

interface Props {
  slug: string;
  queued: QueuedMessage[];
  busy: boolean;
}

export function QueuedList({ slug, queued, busy }: Props) {
  if (!queued.length) return null;
  const act = async (id: string, send: boolean, failed: string) => {
    try {
      await chatApi.unqueue(slug, send ? { id, send: true } : { id });
    } catch (e) {
      toast("error", failed, errorText(e));
    }
  };
  return (
    <section className="chat-queue" aria-label="Queued messages">
      <span className="chat-queued">Queued, sent after Claude finishes</span>
      <ol className="chat-queue-list">
        {queued.map((q) => (
          <li key={q.id} className="chat-queue-item">
            <span className="chat-queue-text selectable">{q.text}</span>
            <span className="chat-queue-actions">
              <Button size="sm" disabled={busy} title={busy ? "Available when Claude is idle" : "Send this message now"} onClick={() => void act(q.id, true, "Couldn't send the message")}>
                Send now
              </Button>
              <Button size="sm" onClick={() => void act(q.id, false, "Couldn't remove the message")}>
                Remove
              </Button>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
