import { memo, useEffect, useId, useState } from "react";
import { Button } from "@/ui";
import { sameSteps, statusOf, type Step, waiting, worstStatus } from "../derive";
import { useChatEnv } from "../env";
import { ReasoningRow } from "./ReasoningRow";
import { ToolRow } from "./ToolRow";
import { ToolStatus } from "./ToolStatus";

const holds = (steps: Step[], id: string): boolean => steps.some((s) => s.item.id === id || holds(s.kids, id));

export const WorkLog = memo(
  function WorkLog({ steps }: { steps: Step[] }) {
    const { slug, reveal, approvals } = useChatEnv();
    const [open, setOpen] = useState(false);
    const panel = useId();
    const tools = steps.filter((s) => s.item.kind === "tool");
    const worst = worstStatus(tools.map((s) => statusOf(s.item)));

    useEffect(() => {
      if (reveal && holds(steps, reveal.id)) setOpen(true);
    }, [reveal, steps]);

    useEffect(() => {
      if (waiting(steps, approvals)) setOpen(true);
    }, [steps, approvals]);

    return (
      <div className="chat-row chat-work" data-chat-item={steps[0].item.id}>
        <Button size="sm" className="chat-fold chat-work-toggle" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
          <span aria-hidden="true">{open ? "▾" : "▸"}</span> {tools.length} tool {tools.length === 1 ? "call" : "calls"} <ToolStatus status={worst} />
        </Button>
        <div id={panel} hidden={!open} className="chat-work-body">
          {open && steps.map((s) => (s.item.kind === "tool" ? <ToolRow key={s.item.id} step={s} /> : <ReasoningRow key={s.item.id} slug={slug} item={s.item} />))}
        </div>
      </div>
    );
  },
  (a, b) => sameSteps(a.steps, b.steps),
);
