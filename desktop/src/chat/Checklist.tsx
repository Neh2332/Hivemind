import { useId, useMemo, useState } from "react";
import { Button, PlanStep, type PlanStepState } from "@/ui";
import { latestTodos } from "./derive";
import { useChat } from "./store";
import type { ChatItem } from "./types";

const EMPTY_ITEMS: Record<string, ChatItem> = {};
const EMPTY_ORDER: string[] = [];

const STEP: Record<string, PlanStepState> = { pending: "todo", in_progress: "active", completed: "done" };

export function Checklist({ slug, busy }: { slug: string; busy: boolean }) {
  const items = useChat((s) => s.chats[slug]?.items) ?? EMPTY_ITEMS;
  const order = useChat((s) => s.chats[slug]?.order) ?? EMPTY_ORDER;
  const todos = useMemo(() => latestTodos(order, items), [order, items]);
  const [open, setOpen] = useState(false);
  const panel = useId();
  if (!todos.length) return null;
  const done = todos.filter((t) => t.status === "completed").length;
  if (done === todos.length && !busy) return null;
  const active = todos.find((t) => t.status === "in_progress");
  return (
    <div className="chat-checklist">
      <Button size="sm" className="chat-fold" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
        <span aria-hidden="true">{open ? "▾" : "▸"}</span> Tasks: {done} of {todos.length} done{" "}
        {active && <span className="chat-checklist-now">{active.activeForm}</span>}
      </Button>
      <div id={panel} hidden={!open} className="chat-checklist-steps">
        {open && todos.map((t, i) => <PlanStep key={i} readOnly text={t.status === "in_progress" ? t.activeForm : t.content} state={STEP[t.status]} />)}
      </div>
    </div>
  );
}
