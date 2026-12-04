import { memo, useId, useState } from "react";
import { Markdown } from "@/components/Markdown";
import { errorText, toast } from "@/lib/toast";
import { ApprovalCard, Button } from "@/ui";
import { chatApi } from "../api";
import { requestId } from "../derive";
import { useChatEnv } from "../env";
import type { ChatItem } from "../types";
import { RequestNote, useGuarded } from "./RequestCard";

function PendingPlan({ item }: { item: ChatItem }) {
  const { slug, focusInput } = useChatEnv();
  const [message, setMessage] = useState("");
  const { disabled, run } = useGuarded();
  const field = useId();

  const respond = (decision: "allow" | "deny") =>
    run(async () => {
      try {
        const note = message.trim();
        await chatApi.respond(slug, { request_id: requestId(item), decision, ...(decision === "deny" && note ? { message: note } : {}) });
        focusInput();
        return true;
      } catch (e) {
        toast("error", "Couldn't answer the plan", errorText(e));
        return false;
      }
    });

  return (
    <ApprovalCard title="Approve this plan?" approveLabel="Approve" secondaryLabel="Keep planning" disabled={disabled} onApprove={() => void respond("allow")} onSecondary={() => void respond("deny")}>
      <div className="chat-plan">
        <div className="chat-plan-text selectable">
          <Markdown text={item.request?.plan ?? ""} />
        </div>
        <div className="field">
          <label htmlFor={field}>What should change? (optional, sent with Keep planning)</label>
          <textarea id={field} className="textarea chat-plan-note" rows={2} value={message} onChange={(e) => setMessage(e.target.value)} />
        </div>
      </div>
    </ApprovalCard>
  );
}

function DonePlan({ item }: { item: ChatItem }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  return (
    <div className="chat-row chat-plan-done">
      <RequestNote item={item} />
      {item.request?.plan && (
        <>
          <Button size="sm" className="chat-fold" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
            <span aria-hidden="true">{open ? "▾" : "▸"}</span> Plan
          </Button>
          <div id={panel} hidden={!open} className="chat-plan-text selectable">
            {open && <Markdown text={item.request.plan} />}
          </div>
        </>
      )}
    </div>
  );
}

export const PlanCard = memo(function PlanCard({ item }: { item: ChatItem }) {
  if (item.request?.state === "pending") return <PendingPlan item={item} />;
  return <DonePlan item={item} />;
});
