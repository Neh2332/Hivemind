import { useEffect, useId, useMemo, useRef, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { Failed, Loading } from "@/components/LoadState";
import { Modal } from "@/components/Modal";
import { PageHeader } from "@/components/shell/PageHeader";
import { ApiError } from "@/lib/api";
import { confirm } from "@/lib/dialogs";
import {
  type DiffRow,
  type GelatoDraft,
  type GelatoDraftRow,
  type GelatoFacility,
  type GelatoStation,
  cellText,
  confirmDraft,
  discardDraft,
  draftLook,
  flatDiff,
  resendDraft,
  stationOf,
  tierLook,
  useGelato,
  useGelatoDraft,
  useGelatoUi,
} from "@/lib/gelato";
import { useRoving } from "@/lib/roving";
import { errorText, toast } from "@/lib/toast";
import { useApp } from "@/store";
import { Card } from "@/ui";
import { GelatoOff, GelatoSetupNeeded, GelatoStatus, GelatoTabs } from "./GelatoStates";
import "./Gelato.css";
import "./GelatoDrafts.css";

const ROWS_MAX = 500;
const BODY_MAX = 200 * 1024;
const RESEND_MS = 120_000;
const ORPHANS_SHOWN = 5;

const TIER_SENTENCE: Record<GelatoDraftRow["tier"], string> = {
  commit: "Change, needs a read and write sign-in",
  delete: "Delete or cancel, needs its own sign-in for this one command",
};

const CHANGE_WORD: Record<BodyRow["kind"], string> = { changed: "Changed", added: "Added", removed: "Removed", same: "Sent as reported" };

type BodyRow = Omit<DiffRow, "kind"> & { kind: DiffRow["kind"] | "same" };

const valueText = (v: unknown) => (v === undefined ? "" : typeof v === "string" ? JSON.stringify(v) : (JSON.stringify(v) ?? String(v)));

const NON_ASCII = /[^\x20-\x7e]/;

const oddRow = (r: BodyRow) => NON_ASCII.test(r.path) || NON_ASCII.test(valueText(r.before)) || NON_ASCII.test(valueText(r.after));

export function bodyRows(before: unknown, body: unknown): { rows: BodyRow[]; truncated: number; odd: number } {
  const diff = new Map(flatDiff(before, body, Infinity).rows.map((r) => [r.path, r]));
  const leaves: BodyRow[] = flatDiff(null, body, Infinity).rows.map((r) => diff.get(r.path) ?? { ...r, before: r.after, kind: "same" });
  const all = [...leaves, ...[...diff.values()].filter((r) => r.kind === "removed")].sort((a, b) => Number(a.kind === "same") - Number(b.kind === "same"));
  return { rows: all.slice(0, ROWS_MAX), truncated: Math.max(0, all.length - ROWS_MAX), odd: all.filter(oddRow).length };
}

const useBodyRows = (draft: GelatoDraft) => useMemo(() => bodyRows(draft.before, draft.body), [draft.before, draft.body]);

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
};

const facilityText = (f: GelatoFacility | null) => (f ? `${f.name} (${f.code})` : "Unknown facility");

function Tagged({ text }: { text: string }) {
  return (
    <>
      {text}
      {NON_ASCII.test(text) && <span className="muted gelato-type"> non-ASCII</span>}
    </>
  );
}

const newestFirst = (rows: GelatoDraftRow[]) => [...rows].sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));

function mismatch(row: GelatoDraftRow, station: GelatoStation): string {
  const sessions = station.session.sessions.filter((s) => s.facility);
  if (!row.facility || !sessions.length || sessions.some((s) => s.facility!.code === row.facility!.code)) return "";
  return `This draft is for ${facilityText(row.facility)}. Your current session is for ${facilityText(sessions[0].facility)}. Claude will ask for a new sign-in for ${row.facility.code}.`;
}

function Note({ children }: { children: string }) {
  return (
    <p className="gelato-text gelato-note">
      <span aria-hidden="true">! </span>
      {children}
    </p>
  );
}

function WhatRuns({ draft, caption }: { draft: GelatoDraft; caption: string }) {
  const { row } = draft;
  return (
    <table className="table gelato-kv">
      <caption className="sr-only">{caption}</caption>
      <tbody>
        <tr>
          <th scope="row">Skill</th>
          <td className="gelato-text">{row.skill}</td>
        </tr>
        <tr>
          <th scope="row">Command</th>
          <td className="gelato-text">{row.command}</td>
        </tr>
        <tr>
          <th scope="row">Tier</th>
          <td>{TIER_SENTENCE[row.tier] ?? tierLook(row.tier).word}</td>
        </tr>
        <tr>
          <th scope="row">Facility</th>
          <td className="gelato-text">{row.facility ? `${row.facility.code} (${row.facility.name})` : "Unknown facility"}</td>
        </tr>
        {Object.entries(draft.args).map(([key, value]) => (
          <tr key={key}>
            <th scope="row" className="gelato-text gelato-mono">{`--${key}`}</th>
            <td className="gelato-text gelato-mono">
              {String(value)}
              {typeof value === "number" && <span className="muted gelato-type"> number</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Changes({ draft }: { draft: GelatoDraft }) {
  const { rows, truncated } = useBodyRows(draft);
  if (!rows.length) return <p className="muted">This draft has no body.</p>;
  return (
    <>
      <div className="gelato-scroll" role="region" aria-label="Changes, scrollable" tabIndex={0}>
        <table className="table gelato-diff">
          <caption className="sr-only">Changes</caption>
          <thead>
            <tr>
              <th scope="col">Field</th>
              <th scope="col">Claude's report of current values</th>
              <th scope="col">After</th>
              <th scope="col">Change</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.kind}${r.path}`}>
                <th scope="row" className="gelato-text gelato-mono">
                  <Tagged text={r.path || "(whole body)"} />
                </th>
                <td className="gelato-text gelato-mono">
                  <Tagged text={valueText(r.before)} />
                </td>
                <td className="gelato-text gelato-mono">
                  <Tagged text={valueText(r.after)} />
                </td>
                <td>{CHANGE_WORD[r.kind]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {truncated > 0 && <p className="muted gelato-meta">{`${truncated} more ${truncated === 1 ? "field isn't" : "fields aren't"} listed. Show full body has all of them.`}</p>}
    </>
  );
}

function FullBody({ body, id }: { body: unknown; id: string }) {
  const pretty = JSON.stringify(body, null, 2) ?? "";
  const text = pretty.length > BODY_MAX ? (JSON.stringify(body) ?? "") : pretty;
  return (
    <div id={id}>
      <pre className="gelato-body" role="region" aria-label="Full body" tabIndex={0}>
        {text.length > BODY_MAX ? text.slice(0, BODY_MAX) : text}
      </pre>
      {text.length > BODY_MAX && <p className="muted gelato-meta">Cut at 200 KB.</p>}
    </div>
  );
}

function Outcome({ outcome }: { outcome: NonNullable<GelatoDraft["outcome"]> }) {
  const titleId = useId();
  const read = outcome.read_back;
  return (
    <section className="gelato-section" aria-labelledby={titleId}>
      <h3 id={titleId}>Outcome</h3>
      <div className="gelato-line">
        <GelatoStatus look={draftLook(outcome.status)} />
        {outcome.finished_at && <span className="muted gelato-meta">Finished {when(outcome.finished_at)}</span>}
      </div>
      {outcome.message && <p className="gelato-text">{outcome.message}</p>}
      {read && read.columns.length > 0 && (
        <div className="gelato-scroll" role="region" aria-label="Read back, scrollable" tabIndex={0}>
          <table className="table">
            <caption className="sr-only">Read back</caption>
            <thead>
              <tr>
                {read.columns.map((c, i) => (
                  <th key={i} scope="col" className="gelato-text">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {read.rows.map((cells, i) => (
                <tr key={i}>
                  {cells.map((c, j) => (
                    <td key={j} className="gelato-text">
                      {cellText(c)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function ConfirmModal({ slug, shown, onClose }: { slug: string; shown: GelatoDraft; onClose: () => void }) {
  const [draft] = useState(shown);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const { odd } = useBodyRows(draft);
  const { row } = draft;
  const send = async () => {
    if (busy) return;
    setBusy(true);
    setProblem("");
    try {
      await confirmDraft(slug, row.id, draft.sha);
      toast("success", "Confirmed and sent to Claude");
      onClose();
    } catch (e) {
      const text = errorText(e);
      if (e instanceof ApiError && e.status === 409 && /Send to Claude again/.test(text)) {
        toast("warning", "Confirmed, not sent yet", text);
        onClose();
      } else {
        setProblem(text);
        setBusy(false);
      }
    }
  };
  return (
    <Modal
      title="Confirm this change?"
      tone={row.tier === "delete" ? "danger" : "warning"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" data-autofocus onClick={onClose}>
            Back
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void send()}>
            Confirm
          </button>
        </>
      }
    >
      <WhatRuns draft={draft} caption="What runs" />
      {odd > 0 && <Note>{odd === 1 ? "1 field has non-ASCII characters." : `${odd} fields have non-ASCII characters.`}</Note>}
      <p className="hint">Claude runs it only after you also approve Gelato's sign-in in your browser.</p>
      {problem && (
        <p className="gelato-text gelato-problem" role="alert">
          {problem}
        </p>
      )}
    </Modal>
  );
}

function useResendReady(row: GelatoDraftRow, resent: number): boolean {
  const server = row.sent ? Date.parse(row.decided_at) + RESEND_MS : 0;
  const due = Math.max(Number.isNaN(server) ? 0 : server, resent ? resent + RESEND_MS : 0);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const wait = due - Date.now();
    if (!(wait > 0)) return;
    const t = setTimeout(() => setNow(Date.now()), wait + 50);
    return () => clearTimeout(t);
  }, [due]);
  if (row.state !== "confirmed" || !row.ours) return false;
  return now >= due;
}

async function discard(slug: string, id: string) {
  const ok = await confirm({
    title: "Discard this draft?",
    body: "Claude won't run it. Ask Claude for a new draft if you change your mind.",
    confirmLabel: "Discard",
    tone: "danger",
  });
  if (ok) await discardDraft(slug, id);
}

async function resendAgain(slug: string, id: string): Promise<boolean> {
  const ok = await confirm({
    title: "Send to Claude again?",
    body: "Claude may already have run it. Check the Claude terminal and the Gelato account first.",
    confirmLabel: "Send again",
  });
  return ok && (await resendDraft(slug, id)) !== undefined;
}

function Detail({ slug, station, draft }: { slug: string; station: GelatoStation; draft: GelatoDraft }) {
  const [seen, setSeen] = useState(draft);
  const shown = draft.sha === seen.sha ? draft : seen;
  const { row } = shown;
  const titleId = useId();
  const runsId = useId();
  const changesId = useId();
  const bodyId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [confirming, setConfirming] = useState(false);
  const [full, setFull] = useState(false);
  const [resent, setResent] = useState(0);
  const resend = useResendReady(row, resent);
  const facility = mismatch(row, station);
  const hasBody = shown.body !== null && shown.body !== undefined;
  const focusKey = `${row.state}:${resend}`;
  const lastKey = useRef(focusKey);
  useEffect(() => {
    if (lastKey.current !== focusKey && (!document.activeElement || document.activeElement === document.body)) heading.current?.focus();
    lastKey.current = focusKey;
  }, [focusKey]);
  return (
    <Card as="section" className="gelato-detail" aria-labelledby={titleId}>
      <div className="gelato-line">
        <h2 id={titleId} ref={heading} tabIndex={-1} className="gelato-text">
          {row.title}
        </h2>
        <GelatoStatus look={draftLook(row.state)} />
      </div>
      {draft.sha !== seen.sha && (
        <div className="gelato-line">
          <Note>This draft changed while you were looking.</Note>
          <button type="button" className="btn" onClick={() => setSeen(draft)}>
            Show the new version
          </button>
        </div>
      )}
      {shown.summary && <p className="gelato-text">{shown.summary}</p>}
      {row.state === "invalid" && row.problem && <p className="gelato-text gelato-problem">{row.problem}</p>}
      {facility && <Note>{facility}</Note>}
      {row.changed && <Note>The draft file changed after you confirmed. Claude runs the copy you confirmed.</Note>}
      <div className="gelato-actions">
        {row.state === "pending" && (
          <button type="button" className="btn primary" onClick={() => setConfirming(true)}>
            Confirm and run…
          </button>
        )}
        {resend && (
          <button type="button" className="btn" onClick={() => void resendAgain(slug, row.id).then((ok) => ok && setResent(Date.now()))}>
            Send to Claude again
          </button>
        )}
        {(row.state === "pending" || row.state === "invalid") && (
          <button type="button" className="btn" onClick={() => void discard(slug, row.id)}>
            Discard
          </button>
        )}
        {hasBody && (
          <button type="button" className="btn" aria-expanded={full} aria-controls={bodyId} onClick={() => setFull(!full)}>
            {full ? "Hide full body" : "Show full body"}
          </button>
        )}
      </div>
      {full && hasBody && <FullBody body={shown.body} id={bodyId} />}
      <section className="gelato-section" aria-labelledby={runsId}>
        <h3 id={runsId}>What runs</h3>
        <WhatRuns draft={shown} caption="What runs" />
      </section>
      <section className="gelato-section" aria-labelledby={changesId}>
        <h3 id={changesId}>Changes</h3>
        <Changes draft={shown} />
      </section>
      {shown.outcome && <Outcome outcome={shown.outcome} />}
      {confirming && <ConfirmModal slug={slug} shown={shown} onClose={() => setConfirming(false)} />}
    </Card>
  );
}

function DetailLoader({ slug, station, id }: { slug: string; station: GelatoStation; id: string }) {
  const { data, error, refetch } = useGelatoDraft(slug, id);
  if (!data && error) return <Failed title="Couldn't load this draft" detail={errorText(error)} onRetry={() => void refetch()} />;
  if (!data) return <Loading what="the draft" />;
  return <Detail key={data.row.id} slug={slug} station={station} draft={data} />;
}

function DraftList({ rows, selected }: { rows: GelatoDraftRow[]; selected: string }) {
  const ref = useRef<HTMLUListElement>(null);
  const { onKeyDown } = useRoving(ref, { orientation: "vertical", selector: "button", loop: false });
  return (
    <ul ref={ref} className="gelato-draft-list" aria-label="Drafts" onKeyDown={onKeyDown}>
      {rows.map((d) => (
        <li key={d.id}>
          <button type="button" className="gelato-draft-pick" aria-current={d.id === selected ? "true" : undefined} onClick={() => useGelatoUi.setState({ draft: d.id })}>
            <span className="gelato-text gelato-draft-title">{d.title}</span>
            <span className="gelato-text muted gelato-meta">{`${d.skill} ${d.command}`}</span>
            <span className="gelato-line">
              <GelatoStatus look={tierLook(d.tier)} />
              <GelatoStatus look={draftLook(d.state)} />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Orphans({ station }: { station: GelatoStation }) {
  const count = station.orphans.length;
  if (!count) return null;
  return (
    <Card variant="attention" small className="gelato-orphan-card" role="status">
      {station.orphans.slice(0, ORPHANS_SHOWN).map((o) => (
        <Note key={o.id}>{`Claude reported a change you didn't confirm here: ${o.id}`}</Note>
      ))}
      {count > ORPHANS_SHOWN && <p className="muted">and {count - ORPHANS_SHOWN} more</p>}
    </Card>
  );
}

function Body({ slug }: { slug: string }) {
  const { data, error, refetch } = useGelato(slug, true);
  const picked = useGelatoUi((s) => s.draft);
  const station = stationOf(data);
  if (!data && error) return <Failed title="Couldn't load the Gelato station" detail={errorText(error)} onRetry={() => void refetch()} />;
  if (!data) return <Loading what="drafts" />;
  if (!station) return null;
  const rows = newestFirst(station.drafts);
  const selected = rows.find((d) => d.id === picked)?.id ?? rows[0]?.id ?? "";
  return (
    <>
      <GelatoSetupNeeded plugin={station.plugin} quiet />
      <Orphans station={station} />
      {rows.length === 0 ? (
        <EmptyState title="No drafts" body="When you ask Claude for a change, it appears here for you to confirm." />
      ) : (
        <div className="gelato-drafts">
          <DraftList rows={rows} selected={selected} />
          <DetailLoader key={selected} slug={slug} station={station} id={selected} />
        </div>
      )}
    </>
  );
}

export function GelatoDrafts() {
  const slug = useApp((s) => s.slug);
  const { data } = useGelato(slug, !!slug);
  if (!slug) return null;
  if (data && !stationOf(data)) return <GelatoOff />;
  return (
    <div className="view gelato-view">
      <PageHeader title="Gelato drafts" />
      <GelatoTabs />
      <div className="view-body">
        <Body slug={slug} />
      </div>
    </div>
  );
}

