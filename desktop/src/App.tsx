import { QueryClientProvider } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { Backdrop } from "@/components/shell/Backdrop";
import { Workbench } from "@/components/Workbench";
import { ApiClient, setApi } from "@/lib/api";
import { connect } from "@/lib/connection";
import { setPlatform } from "@/lib/platform";
import { applyChange, queryClient } from "@/lib/queries";
import { listenForOpenRequests, openTarget } from "@/lib/open";
import { LiveStream, setStream } from "@/lib/stream";
import "./components/Boot.css";

type Boot = { state: "connecting" } | { state: "error"; message: string } | { state: "ready"; version?: string };

export function App() {
  const [boot, setBoot] = useState<Boot>({ state: "connecting" });

  const start = useCallback(async () => {
    setBoot({ state: "connecting" });
    try {
      const conn = await connect();
      const client = new ApiClient(conn);
      const health = await client.get<{ version: string; platform?: string; windows_build?: number | null }>("/api/health");
      setPlatform({ platform: health.platform ?? "other", windowsBuild: health.windows_build ?? null });
      setApi(client);
      const live = new LiveStream(client);
      live.onChange(applyChange);
      setStream(live);
      live.start();
      setBoot({ state: "ready", version: health.version });
      void openTarget(conn.open).catch(() => undefined);
      void listenForOpenRequests();
    } catch (e) {
      setBoot({ state: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }, []);

  useEffect(() => {
    void start();
  }, [start]);

  if (boot.state !== "ready") {
    return (
      <div className="boot" data-tauri-drag-region>
        <Backdrop />
        <img src="/logo.png" alt="Hivemind" className={boot.state === "connecting" ? "pulse" : ""} draggable={false} />
        <h1>Hivemind</h1>
        {boot.state === "connecting" ? (
          <p className="muted">Starting the hive…</p>
        ) : (
          <div className="boot-error">
            <p className="selectable">{boot.message}</p>
            <button className="btn primary" onClick={() => void start()}>
              Try again
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <QueryClientProvider client={queryClient}>
      <Workbench />
    </QueryClientProvider>
  );
}
