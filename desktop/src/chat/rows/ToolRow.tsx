import { memo, useEffect, useId, useState } from "react";
import { Button } from "@/ui";
import { isAgentTool, relPath, sameSteps, statusOf, type Step, waiting } from "../derive";
import { useChatEnv } from "../env";
import { ToolStatus } from "./ToolStatus";

const PATH_TOOLS = ["Read", "Edit", "Write", "MultiEdit", "NotebookEdit"];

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
    const { item, kids } = step;
    const tool = item.tool!;
    const { root, approvals } = useChatEnv();
    const [open, setOpen] = useState(false);
    const [kidsOpen, setKidsOpen] = useState(false);
    const body = useId();
    const nested = useId();
    const status = statusOf(item);
    const detail = tool.detail ? (PATH_TOOLS.includes(tool.name) || tool.path ? relPath(tool.detail, root) : tool.detail) : "";
    const input = tool.command ?? inputText(tool.input);

    useEffect(() => {
      if (waiting(kids, approvals)) setKidsOpen(true);
    }, [kids, approvals]);

    return (
      <div className="chat-tool" data-chat-item={item.id}>
        <button type="button" className="chat-tool-head" aria-expanded={open} aria-controls={body} onClick={() => setOpen(!open)}>
          <span className={status === "running" ? `chat-tool-dot is-${status} hm-pulse` : `chat-tool-dot is-${status}`} aria-hidden="true" />
          <span className="chat-tool-name">{tool.name}</span> {detail && <span className="chat-tool-arg">{detail}</span>}{" "}
          <span className="chat-tool-result">
            <ToolStatus status={status} />
          </span>
        </button>
        {tool.progress && isAgentTool(item) && <div className="chat-tool-progress selectable">{tool.progress}</div>}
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
