import { useEffect, useState } from "react";
import { stream } from "@/lib/stream";

const current = () => {
  try {
    return stream();
  } catch {
    return null;
  }
};

export function LivePill() {
  const [live, setLive] = useState(() => current()?.connected ?? false);
  useEffect(() => current()?.onStatus(setLive), []);
  return (
    <span className={`live-pill ${live ? "is-live" : "is-off"}`} title={live ? "Live updates connected" : "Reconnecting to Hivemind's local server"}>
      <span aria-hidden="true">{live ? "●" : "○"}</span> {live ? "Live" : "Offline"}
    </span>
  );
}
