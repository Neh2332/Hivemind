import { ChevronDown, Code } from "lucide-react";
import { memo, useEffect, useId, useRef, useState } from "react";
import { sameSteps, statusOf, type Step, waiting, worstStatus } from "../derive";
import { useChatEnv } from "../env";
import type { ChatItem } from "../types";
import { ApprovalRequest, RequestCard } from "./RequestCard";
import { ReasoningRow } from "./ReasoningRow";
import { ToolRow } from "./ToolRow";
import { ToolStatus } from "./ToolStatus";

const flat = (steps: Step[]): ChatItem[] => steps.flatMap((s) => [s.item, ...flat(s.kids)]);

const requestsOf = (steps: Step[]): ChatItem[] => steps.flatMap((s) => [...s.requests, ...requestsOf(s.kids)]);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export const WorkLog = memo(
  function WorkLog({ steps }: { steps: Step[] }) {
    const { slug, approvals } = useChatEnv();
    const bodyId = useId();
    const tools = steps.filter((s) => s.item.kind === "tool");
    const statuses = tools.map((s) => statusOf(s.item));
    const worst = worstStatus(statuses);
    const failed = statuses.filter((s) => s === "error").length;
    const ids = flat(steps);
    const mine = approvals.filter((a) => a.tool_use_id && ids.some((i) => i.id === a.tool_use_id));
    const auto = ids.some((i) => i.kind === "tool" && ["error", "running"].includes(statusOf(i))) || waiting(steps, approvals);
    const [open, setOpen] = useState(auto);
    const seen = useRef(open);
    if (open) seen.current = true;

    useEffect(() => {
      if (auto) setOpen(true);
    }, [auto]);

    const names = [...new Set(tools.map((s) => s.item.tool!.name))].join(" · ");
    const requests = requestsOf(steps);

    return (
      <>
        <div className="chat-row chat-tools" data-chat-item={steps[0].item.id}>
          <button type="button" className="chat-tools-head" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
            <span className="hm-hex chat-tools-icon" aria-hidden="true">
              <Code size={14} />
            </span>
            <span className="chat-tools-title">Used {plural(tools.length, "tool")}</span> <span className="chat-tools-names">{names}</span>
            {failed > 0 && <span className="chat-tools-error">{plural(failed, "error")}</span>}
            {worst !== "done" && worst !== "error" && (
              <span className="sr-only">
                , <ToolStatus status={worst} />
              </span>
            )}
            <ChevronDown className="chat-tools-chevron" size={16} aria-hidden="true" />
          </button>
          <div id={bodyId} className="chat-tools-body" data-open={open} inert={!open}>
            <div className="chat-tools-inner">
              {seen.current && steps.map((s) => (s.item.kind === "tool" ? <ToolRow key={s.item.id} step={s} /> : <ReasoningRow key={s.item.id} slug={slug} item={s.item} />))}
            </div>
          </div>
        </div>
        {mine.map((a) => (
          <ApprovalRequest key={a.id} a={a} />
        ))}
        {requests.map((r) => (
          <RequestCard key={r.id} item={r} />
        ))}
      </>
    );
  },
  (a, b) => sameSteps(a.steps, b.steps),
);
