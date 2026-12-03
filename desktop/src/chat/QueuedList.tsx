import { errorText, toast } from "@/lib/toast";
import { Button } from "@/ui";
import { chatApi, type UnqueueBody } from "./api";
import { MAX_ATTACHMENTS } from "./Composer";
import { useDrafts } from "./drafts";
import type { QueuedMessage } from "./types";

interface Props {
  slug: string;
  queued: QueuedMessage[];
  busy: boolean;
  onEdited?: () => void;
}

export function QueuedList({ slug, queued, busy, onEdited }: Props) {
  if (!queued.length) return null;
  const act = async (body: UnqueueBody, failed: string): Promise<boolean> => {
    try {
      await chatApi.unqueue(slug, body);
      return true;
    } catch (e) {
      toast("error", failed, errorText(e));
      return false;
    }
  };
  const edit = async (q: QueuedMessage) => {
    if (!(await act({ id: q.id }, "Couldn't edit the message"))) return;
    useDrafts.getState().update(slug, (d) => ({
      text: d.text ? `${q.text}\n${d.text}` : q.text,
      attachments: [...d.attachments, ...(q.attachments ?? []).filter((n) => !d.attachments.includes(n))].slice(0, MAX_ATTACHMENTS),
    }));
    onEdited?.();
  };
  return (
    <section className="chat-queue" aria-label="Queued messages">
      <span className="chat-queued">Queued, sent after Claude finishes</span>
      <ol className="chat-queue-list">
        {queued.map((q) => (
          <li key={q.id} className="chat-queue-item">
            <span className="chat-queue-text selectable">{q.text}</span>
            <span className="chat-queue-actions">
              <Button size="sm" disabled={busy} title={busy ? "Available when Claude is idle" : "Send this message now"} onClick={() => void act({ id: q.id, send: true }, "Couldn't send the message")}>
                Send now
              </Button>
              <Button size="sm" title="Stop the running turn and send this message first. Claude restarts." onClick={() => void act({ id: q.id, steer: true }, "Couldn't steer with the message")}>
                Steer now
              </Button>
              <Button size="sm" title="Move this message back into the message box" onClick={() => void edit(q)}>
                Edit
              </Button>
              <Button size="sm" onClick={() => void act({ id: q.id }, "Couldn't remove the message")}>
                Remove
              </Button>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
