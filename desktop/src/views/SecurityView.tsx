import { ShieldCheck } from "lucide-react";
import { api, ws } from "@/lib/api";
import { confirm } from "@/lib/dialogs";
import { clockTime } from "@/lib/format";
import { keysFor, useSecurity } from "@/lib/queries";
import { run } from "@/lib/toast";
import { useApp } from "@/store";

export function SecurityView() {
  const slug = useApp((s) => s.slug)!;
  const { data } = useSecurity(slug);
  const rows = (data ?? []).slice().reverse();
  const open = rows.filter((r) => r.status === "open").length;

  const resolve = async (id: string, status: "dismissed" | "quarantined", source?: string) => {
    if (status === "quarantined") {
      const ok = await confirm({
        title: `Quarantine ${source}?`,
        body: "The file moves to .hivemind/quarantine/ and delegation for its task resumes.",
        confirmLabel: "Quarantine",
        tone: "danger",
      });
      if (!ok) return;
    }
    await run(() => api().post(`${ws(slug)}/security/${encodeURIComponent(id)}`, { status }), { invalidate: keysFor(slug, "security", "overview", "needs") });
  };

  return (
    <div className="view">
      <div className="view-header">
        <h1>Security</h1>
        <span className="muted">{open ? `${open} open` : "Nothing open"}</span>
      </div>
      <div className="view-body">
        {rows.length === 0 ? (
          <div className="empty">
            <ShieldCheck size={24} color="var(--success)" />
            <h2>Nothing flagged</h2>
            <p>Hivemind scans what agents write and read for prompt injections and hidden text, and blocks risky commands. Anything it catches shows up here.</p>
          </div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                <th>Kind</th>
                <th>Where</th>
                <th>Detail</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="mono muted" style={{ fontSize: 12 }}>
                    {r.ts ? clockTime(r.ts) : ""}
                  </td>
                  <td>
                    <span className="badge danger">{r.kind}</span>
                  </td>
                  <td className="mono truncate" style={{ maxWidth: 220, fontSize: 12 }} title={r.source}>
                    {r.source}
                  </td>
                  <td className="selectable" style={{ wordBreak: "break-word" }}>
                    {r.detail}
                  </td>
                  <td>
                    <span className={`badge ${r.status === "open" ? "warning" : ""}`}>{r.status}</span>
                  </td>
                  <td style={{ whiteSpace: "nowrap", textAlign: "right" }}>
                    {r.status === "open" && (
                      <>
                        <button className="btn sm" onClick={() => void resolve(r.id, "dismissed")}>
                          Allow
                        </button>{" "}
                        <button className="btn sm danger" onClick={() => void resolve(r.id, "quarantined", r.source)}>
                          Quarantine
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
