import { useQuery } from "@tanstack/react-query";
import { Plug } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import { run } from "@/lib/toast";
import { Modal } from "./Modal";

interface Target {
  target: string;
  ok: boolean;
  detail: string;
}

interface Status {
  cli: string | null;
  cli_found: boolean;
  hm: string[];
  targets: Target[];
}

const LABELS: Record<string, string> = { claude: "Claude Code", desktop: "Claude Desktop", zed: "Zed" };

export function StateWord({ ok, yes, no }: { ok: boolean; yes: string; no: string }) {
  return (
    <span className={`hv-status is-${ok ? "done" : "fail"}`}>
      <span aria-hidden="true">{ok ? "✓" : "✕"}</span> {ok ? yes : no}
    </span>
  );
}

export function useClaudeStatus() {
  return useQuery({ queryKey: ["claude-status"], queryFn: () => api().get<Status>("/api/claude/status"), staleTime: 60_000 });
}

export function ConnectClaudeDialog({ onClose }: { onClose: () => void }) {
  const { data, refetch, isLoading } = useClaudeStatus();
  const [busy, setBusy] = useState(false);

  const connect = async (targets: string[]) => {
    setBusy(true);
    await run(() => api().post<{ ok: boolean; results: Target[] }>("/api/claude/connect", { targets }), { success: "Connected. New Claude chats get the hivemind tools.", invalidate: [["claude-status"]] });
    setBusy(false);
    void refetch();
  };

  return (
    <Modal title="Connect Claude Code to Hivemind" onClose={onClose} width={560}>
      <p style={{ margin: 0, color: "var(--ink-soft)" }}>
        Claude in the terminal controls Hivemind through the <code>hivemind</code> MCP server: it reads tasks and messages, creates tasks and
        flags things for you. Hooks report everything it does, so this window stays live.
      </p>
      {isLoading && <div className="spinner" />}
      {data && (
        <div className="col">
          <div className="row">
            <StateWord ok={data.cli_found} yes="Found" no="Not found" />
            <span className="grow">
              claude CLI {data.cli_found ? <span className="muted mono">{data.cli}</span> : "not found on PATH. Install Claude Code first."}
            </span>
          </div>
          {data.targets.map((t) => (
            <div className="row" key={t.target}>
              <StateWord ok={t.ok} yes="Connected" no="Not connected" />
              <span className="grow">
                <b>{LABELS[t.target] ?? t.target}</b> <span className="muted">{t.detail.replace(/^[^:]+:\s*/, "")}</span>
              </span>
              {!t.ok && (
                <button className="btn sm primary" disabled={busy} onClick={() => void connect([t.target])}>
                  <Plug size={13} /> Connect {LABELS[t.target] ?? t.target}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      <span className="hint">
        This runs <code>hm connect</code>, which registers the server at user scope and backs up every file it changes to ~/.hivemind/backups.
      </span>
    </Modal>
  );
}
