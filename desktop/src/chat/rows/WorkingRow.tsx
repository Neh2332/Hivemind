import { memo } from "react";
import { formatElapsed } from "../derive";
import type { ChatItem } from "../types";
import { useNow } from "../useNow";

interface Props {
  since: number | null;
  tool: ChatItem | null;
}

const Live = memo(function Live({ since, tool }: Props) {
  const now = useNow();
  const t = tool?.tool;
  return (
    <div className="chat-row chat-working">
      <span className="hm-pulse" aria-hidden="true">
        ✻
      </span>{" "}
      Working…
      {since !== null && <span className="chat-working-time"> {formatElapsed(now - since)}</span>}
      {t && (
        <span className="chat-working-tool">
          {" "}
          {t.name}
          {t.detail ? ` ${t.detail}` : ""}
          {t.progress ? ` · ${t.progress}` : ""}
        </span>
      )}
    </div>
  );
});

export function WorkingRow({ state, since, tool }: { state: string; since: number | null; tool: ChatItem | null }) {
  if (state === "waiting") {
    return (
      <div className="chat-row chat-working is-waiting">
        <span aria-hidden="true">?</span> Waiting for you
      </div>
    );
  }
  if (state !== "starting" && state !== "running") return null;
  return <Live since={since} tool={tool} />;
}
