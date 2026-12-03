import { memo, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/ui";
import { isAgentTool, relPath, sameSteps, statusOf, type Step, waiting } from "../derive";
import { useChatEnv } from "../env";
import { ApprovalRequest, RequestCard } from "./RequestCard";
import { ToolStatus } from "./ToolStatus";

const PATH_TOOLS = ["Read", "Edit", "Write", "MultiEdit", "NotebookEdit"];

const within = (kids: Step[], id: string): boolean => kids.some((k) => k.item.id === id || within(k.kids, id));

const inputText = (input: unknown): string => {
  if (input === undefined || input === null) return "";
  if (typeof input === "string") return input;
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return String(input);
  }
};

export const ToolRow = memo(
  function ToolRow({ step }: { step: Step }) {
    const { item, kids, requests } = step;
    const tool = item.tool!;
    const { reveal, root, approvals } = useChatEnv();
    const mine = approvals.filter((a) => a.tool_use_id === item.id);
    const [open, setOpen] = useState(false);
    const [kidsOpen, setKidsOpen] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    const body = useId();
    const nested = useId();
    const status = statusOf(item);
    const detail = tool.detail ? (PATH_TOOLS.includes(tool.name) || tool.path ? relPath(tool.detail, root) : tool.detail) : "";
    const input = tool.command ?? inputText(tool.input);

    useEffect(() => {
      if (!reveal) return;
      if (reveal.id === item.id) {
        setKidsOpen(true);
        box.current?.scrollIntoView?.({ block: "nearest" });
        box.current?.querySelector("button")?.focus({ preventScroll: true });
      } else if (within(kids, reveal.id)) setKidsOpen(true);
    }, [reveal, item.id, kids]);

    useEffect(() => {
      if (waiting(kids, approvals)) setKidsOpen(true);
    }, [kids, approvals]);

    return (
      <div ref={box} className="chat-tool" data-chat-item={item.id}>
        <Button size="sm" className="chat-tool-head" aria-expanded={open} aria-controls={body} onClick={() => setOpen(!open)}>
          <span className={`chat-tool-mark is-${status}`} aria-hidden="true">
            ●
          </span>
          <span className="chat-tool-name">{tool.name}</span> {detail && <span className="chat-tool-detail">{detail}</span>} <ToolStatus status={status} />
        </Button>
        {tool.progress && isAgentTool(item) && <div className="chat-tool-progress selectable">{tool.progress}</div>}
        {(mine.length > 0 || requests.length > 0) && (
          <div className="chat-tool-request">
            {mine.map((a) => (
              <ApprovalRequest key={a.id} a={a} />
            ))}
            {requests.map((r) => (
              <RequestCard key={r.id} item={r} />
            ))}
          </div>
        )}
        <div id={body} hidden={!open} className="chat-tool-body">
          {open && (
            <>
              {input && (
                <>
                  <div className="chat-tool-label">{tool.command ? "Command" : "Input"}</div>
                  <pre className="chat-tool-pre selectable">{input}</pre>
                </>
              )}
              {tool.output ? (
                <>
                  <div className="chat-tool-label">Output</div>
                  <pre className="chat-tool-pre selectable">
                    <span aria-hidden="true">⎿ </span>
                    {tool.output}
                    {item.truncated && "\n(output cut short)"}
                  </pre>
                </>
              ) : (
                status !== "running" && <div className="chat-tool-label">No output</div>
              )}
            </>
          )}
        </div>
        {kids.length > 0 && (
          <div className="chat-tool-kids">
            <Button size="sm" className="chat-fold" aria-expanded={kidsOpen} aria-controls={nested} onClick={() => setKidsOpen(!kidsOpen)}>
              <span aria-hidden="true">{kidsOpen ? "▾" : "▸"}</span> {kids.length} nested tool {kids.length === 1 ? "call" : "calls"}
            </Button>
            <div id={nested} hidden={!kidsOpen} className="chat-tool-nested">
              {kidsOpen && kids.map((k) => <ToolRow key={k.item.id} step={k} />)}
            </div>
          </div>
        )}
      </div>
    );
  },
  (a, b) => sameSteps([a.step], [b.step]),
);
