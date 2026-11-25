import { useEffect, useRef, useState } from "react";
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
  const [said, setSaid] = useState("");
  const was = useRef(live);
  useEffect(
    () =>
      current()?.onStatus((on) => {
        if (on !== was.current) setSaid(on ? "Reconnected." : "Lost connection to Hivemind's server. Reconnecting.");
        was.current = on;
        setLive(on);
      }),
    [],
  );
  return (
    <>
      <span className={`live-pill ${live ? "is-live" : "is-off"}`} title={live ? "Live updates connected" : "Reconnecting to Hivemind's local server"}>
        <span aria-hidden="true">{live ? "●" : "○"}</span> <span className="live-word">{live ? "Live" : "Offline"}</span>
      </span>
      <span className="sr-only" role="status">
        {said}
      </span>
    </>
  );
}
