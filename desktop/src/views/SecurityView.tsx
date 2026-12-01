import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { ShieldCheck } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Modal } from "@/components/Modal";
import { api, ApiError, ws } from "@/lib/api";
import { confirm } from "@/lib/dialogs";
import { clockTime } from "@/lib/format";
import { AUTO_KEY, keysFor, queryClient, untilText, useAlwaysRules, useAutoApprove, useSecurity } from "@/lib/queries";
import { errorText, run, toast } from "@/lib/toast";
import { useApp } from "@/store";
import "./teamlogs.css";

const HOURS_RE = /^(\d+\.?\d*|\.\d+)$/;

const ITEM_STATUS: Record<string, [symbol: string, tone: string, word: string]> = {
  open: ["!", "waiting", "Open"],
  dismissed: ["✓", "done", "Allowed"],
  quarantined: ["✓", "done", "Quarantined"],
};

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
      <div className="selectable tl-warning-text">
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
          <span className="hint tl-error" role="alert">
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
      else toast("error", "Couldn't remove the rule", errorText(e));
    }
    void queryClient.invalidateQueries({ queryKey: ["always", slug] });
  };

  return (
    <section>
      <h2>Always allowed</h2>
      {rules.length === 0 ? (
        <p className="muted">Nothing is always allowed in this workspace.</p>
      ) : (
        <ul className="tl-list">
          {rules.map((r) => {
            const label = r.detail ? `${r.tool} · ${r.detail}` : r.tool;
            return (
              <li key={r.id} className="row tl-line">
                <span className="selectable mono grow tl-break tl-caption" title={`${r.detail} (${r.length} characters)`}>
                  {label}
                </span>
                <button type="button" className="btn sm danger" aria-label={`Remove ${label}`} onClick={() => void remove(r.id)}>
                  Remove
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function AutoSection() {
  const { data, isError } = useAutoApprove();
  const [asking, setAsking] = useState(false);
  const on = !!data?.on;

  const turnOff = () => run(() => api().post("/api/approvals/auto", { on: false }), { quiet: true, failed: "Couldn't turn off auto-approve", invalidate: [AUTO_KEY] });

  return (
    <section>
      <h2>Auto-approve</h2>
      <div className="row tl-roomy">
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

export function SecurityView({ title = "Security", tabs }: { title?: string; tabs?: ReactNode }) {
  const slug = useApp((s) => s.slug)!;
  const { data, isError, error, refetch } = useSecurity(slug);
  const rows = (data ?? []).slice().reverse();
  const open = rows.filter((r) => r.status === "open").length;

  const resolve = async (id: string, status: "dismissed" | "quarantined", source: string) => {
    const ok = await confirm(
      status === "quarantined"
        ? {
            title: `Quarantine ${source}?`,
            body: "The file moves to .hivemind/quarantine/ and delegation for its task resumes.",
            confirmLabel: "Quarantine",
            tone: "danger",
          }
        : {
            title: `Allow ${source}?`,
            body: "Hivemind stops flagging this file, marks its other open flags as allowed too, and lets its task continue. You can't undo this here.",
            confirmLabel: "Allow",
            tone: "danger",
          },
    );
    if (!ok) return;
    await run(() => api().post(`${ws(slug)}/security/${encodeURIComponent(id)}`, { status }), {
      failed: status === "quarantined" ? `Couldn't quarantine ${source}` : `Couldn't allow ${source}`,
      invalidate: keysFor(slug, "security", "overview", "needs"),
    });
  };

  return (
    <div className="view">
      <PageHeader
        title={title}
        actions={
          <>
            <span className="muted">{open ? `${open} open` : "Nothing open"}</span>
          </>
        }
      />
      {tabs}
      <div className="view-body">
        <AlwaysSection slug={slug} />
        <AutoSection />
        <section aria-labelledby="security-flagged">
          <h2 id="security-flagged">Flagged items</h2>
          {isError && !data ? (
            <div role="alert">
              <EmptyState title="Couldn't load flagged items" body={errorText(error)} action={{ label: "Try again", onClick: () => void refetch() }} />
            </div>
          ) : !data ? (
            <div aria-busy="true">
              <span className="sr-only">Loading flagged items…</span>
            </div>
          ) : rows.length === 0 ? (
            <EmptyState
              icon={<ShieldCheck />}
              title="Nothing flagged"
              body="Hivemind scans what agents write and read for prompt injections and hidden text, and blocks risky commands. Anything it catches shows up here."
            />
          ) : (
            <table className="table" aria-labelledby="security-flagged">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Kind</th>
                  <th scope="col">Where</th>
                  <th scope="col">Detail</th>
                  <th scope="col">Status</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const [symbol, tone, word] = ITEM_STATUS[r.status ?? ""] ?? ["○", "queued", r.status ?? "Unknown"];
                  const what = r.source || (r.kind ? `the ${r.kind.replace(/_/g, " ")} flag` : "this item");
                  return (
                    <tr key={r.id}>
                      <td className="mono muted tl-caption">
                        {r.ts && <time dateTime={r.ts}>{clockTime(r.ts)}</time>}
                      </td>
                      <td>
                        <span className="badge danger">{r.kind?.replace(/_/g, " ")}</span>
                      </td>
                      <td className="mono truncate tl-where tl-caption" title={r.source}>
                        {r.source}
                      </td>
                      <td className="selectable tl-break">
                        {r.detail}
                      </td>
                      <td>
                        <span className={`hv-status is-${tone}`}>
                          <span aria-hidden="true">{symbol}</span> {word}
                        </span>
                      </td>
                      <td className="tl-actions">
                        {r.status === "open" && (
                          <span className="row tl-end">
                            <button type="button" className="btn sm" aria-label={`Allow ${what}`} onClick={() => void resolve(r.id, "dismissed", what)}>
                              Allow
                            </button>
                            <button type="button" className="btn sm danger" aria-label={`Quarantine ${what}`} onClick={() => void resolve(r.id, "quarantined", what)}>
                              Quarantine
                            </button>
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </div>
  );
}
