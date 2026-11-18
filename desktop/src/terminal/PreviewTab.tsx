import { CircleStop, Copy, ExternalLink, RefreshCw, ScrollText } from "lucide-react";
import { useState } from "react";
import { devUrl } from "@/lib/chat";
import { openExternal } from "@/lib/open";
import { useShells } from "@/lib/queries";
import { errorText, toast } from "@/lib/toast";
import { ShellPanel, useShellOutput } from "@/views/team/ShellPanel";
import { sortShells, stopShell } from "@/views/team/shells";
import "@/views/TeamView.css";

export const PREVIEW_SANDBOX = "allow-scripts allow-forms allow-same-origin";

export function canEmbed(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1";
  } catch {
    return false;
  }
}

function copyUrl(url: string): void {
  const p = navigator.clipboard?.writeText(url);
  if (!p) {
    toast("error", "Couldn't copy", "The clipboard is not available.");
    return;
  }
  p.then(
    () => toast("success", "URL copied"),
    (e) => toast("error", "Couldn't copy", errorText(e)),
  );
}

export function PreviewTab({ slug }: { slug: string }) {
  const shells = useShells(slug);
  const servers = sortShells((shells.data ?? []).filter((s) => s.kind === "server" && s.status === "running"));
  const [chosen, setChosen] = useState("");
  const [logs, setLogs] = useState(false);
  const [reloads, setReloads] = useState(0);
  const shell = servers.find((s) => s.id === chosen) ?? servers[0];
  const out = useShellOutput(slug, shell?.id ?? "", !!shell);

  if (!shell) {
    return (
      <div className="empty">
        <p>No dev server is running. Ask Claude to start one, and it shows up here.</p>
      </div>
    );
  }

  const url = devUrl(out.text);
  const embed = url !== null && canEmbed(url);

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, width: "100%" }}>
      <div className="row" style={{ gap: 8, padding: "8px 12px", flexWrap: "wrap", borderBottom: "1px solid var(--border)" }}>
        {servers.length > 1 ? (
          <select aria-label="Dev server" value={shell.id} onChange={(e) => setChosen(e.target.value)}>
            {servers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </select>
        ) : (
          <span className="truncate" title={shell.title}>
            {shell.title}
          </span>
        )}
        <span className="badge accent">● running</span>
        <span className="mono selectable truncate grow" data-testid="preview-url" title={url ?? undefined}>
          {url ?? "Waiting for the server to print its address…"}
        </span>
        {url && (
          <>
            <button className="btn sm" onClick={() => void openExternal(url)} title="Open this address in your browser">
              <ExternalLink size={13} /> Open in browser
            </button>
            <button className="btn sm" onClick={() => copyUrl(url)} title="Copy this address">
              <Copy size={13} /> Copy URL
            </button>
          </>
        )}
        {embed && (
          <button className="btn sm" onClick={() => setReloads((n) => n + 1)} title="Reload the preview">
            <RefreshCw size={13} /> Reload
          </button>
        )}
        <button className="btn sm" aria-pressed={logs} onClick={() => setLogs(!logs)} title="Show the server's output">
          <ScrollText size={13} /> Logs
        </button>
        <button className="btn sm danger" onClick={() => void stopShell(slug, shell)} title="End this server and every process it started">
          <CircleStop size={13} /> Stop server
        </button>
      </div>
      {embed && !logs && (
        <iframe
          key={`${shell.id}:${url}:${reloads}`}
          title="Dev server preview"
          src={url}
          sandbox={PREVIEW_SANDBOX}
          style={{ flex: 1, minHeight: 0, width: "100%", border: "none", background: "#fff" }}
        />
      )}
      {!embed && url && !logs && (
        <div className="empty">
          <p>This address can't be shown here. Use Open in browser.</p>
        </div>
      )}
      {logs && <ShellPanel slug={slug} shell={shell} onRemoved={() => setLogs(false)} />}
    </div>
  );
}
