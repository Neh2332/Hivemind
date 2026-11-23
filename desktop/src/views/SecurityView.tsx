import { PageHeader } from "@/components/shell/PageHeader";
import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Modal } from "@/components/Modal";
import { api, ApiError, ws } from "@/lib/api";
import { confirm } from "@/lib/dialogs";
import { clockTime } from "@/lib/format";
import { AUTO_KEY, keysFor, queryClient, untilText, useAlwaysRules, useAutoApprove, useSecurity } from "@/lib/queries";
import { errorText, run, toast } from "@/lib/toast";
import { useApp } from "@/store";

const HOURS_RE = /^(\d+\.?\d*|\.\d+)$/;

function parseHours(text: string): number | null {
  const t = text.trim();
  const n = Number(t);
  return HOURS_RE.test(t) && Number.isFinite(n) && n >= 0.25 && n <= 72 ? n : null;
}

function TurnOnDialog({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState("1");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const hours = parseHours(text);
  const until = hours === null ? "the time you choose" : untilText(Date.now() / 1000 + hours * 3600);

  const submit = async () => {
    if (busy) return;
    if (hours === null) {
      setError("Enter a number of hours from 0.25 to 72.");
      return;
    }
    setBusy(true);
    try {
      await api().post("/api/approvals/auto", { on: true, hours });
      void queryClient.invalidateQueries({ queryKey: AUTO_KEY });
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Turn on auto-approve?"
      tone="warning"
      width={520}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn danger" disabled={busy} onClick={() => void submit()}>
            Turn on
          </button>
        </>
      }
    >
      <div className="selectable" style={{ color: "var(--text-2)" }}>
        Every approval in every workspace, and every Claude permission prompt, is approved without asking until {until}, including pushes, installs, network commands and edits to settings and secret files. Only hard blocks still apply. This stays on after you close Hivemind.
      </div>
      <div className="field">
        <label htmlFor="auto-hours">Hours (0.25 to 72)</label>
        <input
          id="auto-hours"
          className="input"
          autoFocus
          inputMode="decimal"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setError("");
          }}
          onKeyDown={(e) => e.key === "Enter" && void submit()}
        />
        {error && (
          <span className="hint" role="alert" style={{ color: "var(--danger)" }}>
            {error}
          </span>
        )}
      </div>
    </Modal>
  );
}

function AlwaysSection({ slug }: { slug: string }) {
  const { data } = useAlwaysRules(slug);
  const rules = data?.rules ?? [];

  const remove = async (id: string) => {
    const ok = await confirm({ title: "Remove this rule?", body: "Stop always allowing this? Hivemind asks again next time.", confirmLabel: "Remove", tone: "danger" });
    if (!ok) return;
    try {
      await api().del(`${ws(slug)}/approvals/always/${id}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) toast("info", "That rule is no longer saved.");
      else toast("error", "That didn't work", errorText(e));
    }
    void queryClient.invalidateQueries({ queryKey: ["always", slug] });
  };

  return (
    <section style={{ marginBottom: 24 }}>
      <h2>Always allowed</h2>
      {rules.length === 0 ? (
        <p className="muted">Nothing is always allowed in this workspace.</p>
      ) : (
        <table className="table">
          <tbody>
            {rules.map((r) => (
              <tr key={r.id}>
                <td className="selectable mono" style={{ wordBreak: "break-word", fontSize: 12 }} title={`${r.detail} (${r.length} characters)`}>
                  {r.detail ? `${r.tool} · ${r.detail}` : r.tool}
                </td>
                <td style={{ whiteSpace: "nowrap", textAlign: "right" }}>
                  <button className="btn sm danger" onClick={() => void remove(r.id)}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function AutoSection() {
  const { data, isError } = useAutoApprove();
  const [asking, setAsking] = useState(false);
  const on = !!data?.on;

  const turnOff = () => run(() => api().post("/api/approvals/auto", { on: false }), { quiet: true, invalidate: [AUTO_KEY] });

  return (
    <section style={{ marginBottom: 24 }}>
      <h2>Auto-approve</h2>
      <div className="row" style={{ gap: 12, alignItems: "center" }}>
        {isError ? (
          <span className="badge">? Status unknown</span>
        ) : !data ? (
          <span className="badge">… Checking</span>
        ) : on ? (
          <span className="badge danger">⚠ On until {untilText(data.until)}</span>
        ) : (
          <span className="badge">● Off</span>
        )}
        <button className="btn sm" onClick={() => setAsking(true)}>
          Turn on…
        </button>
        {on && (
          <button className="btn sm" onClick={() => void turnOff()}>
            Turn off
          </button>
        )}
      </div>
      {asking && <TurnOnDialog onClose={() => setAsking(false)} />}
    </section>
  );
}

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
      <PageHeader
        title="Security"
        actions={
          <>
            <span className="muted">{open ? `${open} open` : "Nothing open"}</span>
          </>
        }
      />
      <div className="view-body">
        <AlwaysSection slug={slug} />
        <AutoSection />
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
