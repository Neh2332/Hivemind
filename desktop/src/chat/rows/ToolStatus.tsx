import { TOOL_STATUS } from "../derive";
import type { ToolStatus as Status } from "../types";

export function ToolStatus({ status }: { status: Status }) {
  const look = TOOL_STATUS[status];
  return (
    <span className={`chat-tool-status is-${look.tone}`}>
      <span aria-hidden="true">{look.symbol}</span> {look.word}
    </span>
  );
}
