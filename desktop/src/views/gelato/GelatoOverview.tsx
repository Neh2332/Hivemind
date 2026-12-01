import { useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { Modal } from "@/components/Modal";
import { goToView } from "@/lib/focus";
import { timeAgo } from "@/lib/format";
import {
  AREA_LOOK,
  AREA_TITLES,
  type AreaId,
  type GelatoAreaSummary,
  type GelatoSessionRow,
  type GelatoStation,
  SESSION_LOOK,
  TIER_WORD,
  areaState,
  capLabel,
  draftLook,
  hm,
  refresh,
  refreshAll,
  session,
  sessionState,
  stationOf,
  tierLook,
  useGelato,
  useGelatoOn,
  useGelatoUi,
} from "@/lib/gelato";
import { errorText } from "@/lib/toast";
import { useApp } from "@/store";
import { Card } from "@/ui";
import { GelatoOff, GelatoSetupNeeded, GelatoStatus, GelatoTabs, openClaude } from "./GelatoStates";
import "./Gelato.css";

const titleOf = (a: GelatoAreaSummary) => AREA_TITLES[a.id as AreaId] ?? a.title;

function GateBanner({ gate }: { gate: string }) {
  const action = /approval/i.test(gate)
    ? { label: "Go to approvals", run: () => goToView("review") }
    : /autopilot/i.test(gate)
      ? { label: "Go to Build", run: () => goToView("build") }
      : /claude tab|terminal|claude is/i.test(gate)
        ? { label: "Open Claude", run: openClaude }
        : null;
  return (
    <div className="gelato-banner" role="status">
      <p>
        <span aria-hidden="true">! </span>Can't send to Claude right now: {gate}
      </p>
      {action && (
        <button type="button" className="btn sm" onClick={action.run}>
          {action.label}
        </button>
      )}
    </div>
  );
}

function sessionLine(row: GelatoSessionRow, now: number) {
  const tier = row.tier === "delete" ? `${TIER_WORD.delete}: ${row.delete_command}` : (TIER_WORD[row.tier] ?? row.tier);
  const t = Date.parse(row.expires_at);
  const when = Number.isNaN(t) ? "" : t > now ? `Expires ${hm(row.expires_at)} (in ${Math.max(1, Math.round((t - now) / 60_000))} min)` : `Expired at ${hm(row.expires_at)}`;
  return { tier, when };
}

function SignInDialog({ slug, onClose }: { slug: string; onClose: () => void }) {
  const [facility, setFacility] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (busy) return;
    setBusy(true);
    const res = await session(slug, "sign-in", facility.trim() || undefined);
    setBusy(false);
    if (res) onClose();
  };
  return (
    <Modal
      title="Sign in to Gelato Connect"
      onClose={onClose}
      width={480}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void send()}>
            Sign in
          </button>
        </>
      }
    >
      <p className="hint">Claude starts a read-only Gelato sign-in. Gelato asks you to approve it in your browser.</p>
      <div className="field">
        <label htmlFor="gelato-facility">Facility code (optional)</label>
        <input
          id="gelato-facility"
          className="input"
          autoFocus
          maxLength={64}
          value={facility}
          placeholder="ABC"
          onChange={(e) => setFacility(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void send()}
        />
      </div>
    </Modal>
  );
}

function SessionCard({ slug, station, now }: { slug: string; station: GelatoStation; now: number }) {
  const state = sessionState(station.session, now);
  const needSignIn = state === "signed-out" || state === "expired";
  const [signing, setSigning] = useState(false);
  return (
    <Card as="section" className="gelato-card" aria-labelledby="gelato-session-title">
      <div className="gelato-card-head">
        <h2 id="gelato-session-title">Session</h2>
        <GelatoStatus look={SESSION_LOOK[state]} />
        {station.session.written_at && <span className="muted gelato-meta">Checked {hm(station.session.written_at)}</span>}
      </div>
      {station.session.error && <p className="gelato-text muted">{station.session.error}</p>}
      {station.session.sessions.length > 0 && (
        <ul className="gelato-rows">
          {station.session.sessions.map((row, i) => {
            const { tier, when } = sessionLine(row, now);
            return (
              <li key={i} className="gelato-text">
                <span>{row.facility ? `${row.facility.name} (${row.facility.code})` : "Unknown facility"}</span>
                <span className="muted"> · {tier}</span>
                {when && <span className="muted"> · {when}</span>}
              </li>
            );
          })}
        </ul>
      )}
      <div className="gelato-actions">
        <button type="button" className={needSignIn ? "btn primary" : "btn"} onClick={() => setSigning(true)}>
          {state === "expired" ? "Sign in again…" : "Sign in…"}
        </button>
        <button type="button" className="btn" onClick={() => void session(slug, "status")}>
          Check session
        </button>
        {station.session.sessions.length > 0 && (
          <button type="button" className="btn" onClick={() => void session(slug, "sign-out")}>
            Sign out
          </button>
        )}
      </div>
      <p className="hint">Gelato asks you to approve every sign-in in your browser.</p>
      {signing && <SignInDialog slug={slug} onClose={() => setSigning(false)} />}
    </Card>
  );
}

function AreaTile({ slug, area, now }: { slug: string; area: GelatoAreaSummary; now: number }) {
  const openArea = useGelatoUi((s) => s.openArea);
  const state = areaState(area, now);
  const title = titleOf(area);
  const counts = area.sections.filter((s) => s.count !== null).slice(0, 3);
  return (
    <Card as="li" className="gelato-tile">
      <h3 className="gelato-text">{title}</h3>
      <GelatoStatus look={AREA_LOOK[state]} />
      {area.written_at && (
        <p className="muted gelato-meta">
          Refreshed {hm(area.written_at)} ({timeAgo(area.written_at)})
        </p>
      )}
      {state === "error" && <p className="gelato-text muted">{area.error}</p>}
      {state === "timed-out" && <p className="gelato-meta muted">No answer after 15 minutes. Check the Claude terminal.</p>}
      {counts.length > 0 && (
        <ul className="gelato-counts">
          {counts.map((s) => (
            <li key={s.id} className="gelato-text">
              {s.title} {s.count}
              {s.more ? "+" : ""}
            </li>
          ))}
        </ul>
      )}
      <div className="gelato-actions">
        <button type="button" className="btn sm" aria-label={capLabel(`Open ${title}`)} onClick={() => openArea(area.id)}>
          Open
        </button>
        <button type="button" className="btn sm" aria-label={capLabel(`Refresh ${title}`)} disabled={state === "refreshing"} onClick={() => void refresh(slug, [area.id])}>
          Refresh
        </button>
      </div>
    </Card>
  );
}

const ORPHANS_SHOWN = 5;

function DraftsCard({ station }: { station: GelatoStation }) {
  const openDraft = useGelatoUi((s) => s.openDraft);
  const waiting = station.drafts.filter((d) => d.state === "pending").length;
  const orphans = station.orphans.length;
  return (
    <Card as="section" className="gelato-card" aria-labelledby="gelato-drafts-title">
      <div className="gelato-card-head">
        <h2 id="gelato-drafts-title">Drafts</h2>
        <span className="muted gelato-meta">{waiting ? `${waiting} waiting for you` : "Nothing waiting for you"}</span>
      </div>
      {station.drafts.length === 0 ? (
        <p className="muted">No drafts. When you ask Claude for a change, it appears here for you to confirm.</p>
      ) : (
        <ul className="gelato-rows">
          {station.drafts.slice(0, 5).map((d) => (
            <li key={d.id} className="gelato-draft">
              <GelatoStatus look={tierLook(d.tier)} />
              <span className="gelato-text grow">{d.title}</span>
              <GelatoStatus look={draftLook(d.state)} />
              <button type="button" className="btn sm" aria-label={capLabel(`Review ${d.title}`)} onClick={() => openDraft(d.id)}>
                Review
              </button>
            </li>
          ))}
        </ul>
      )}
      {orphans > 0 && (
        <div className="gelato-orphans">
          <p role="status">{`${orphans} ${orphans === 1 ? "change" : "changes"} you didn't confirm here`}</p>
          {station.orphans.slice(0, ORPHANS_SHOWN).map((o) => (
            <p key={o.id} className="gelato-text">
              <span aria-hidden="true">! </span>Claude reported a change you didn't confirm here: {o.id}
            </p>
          ))}
          {orphans > ORPHANS_SHOWN && <p className="muted">and {orphans - ORPHANS_SHOWN} more</p>}
          <button type="button" className="btn sm" onClick={() => openDraft(null)}>
            Open drafts
          </button>
        </div>
      )}
    </Card>
  );
}

function Body({ slug }: { slug: string }) {
  const { data, error, refetch } = useGelato(slug, true);
  const station = stationOf(data);
  const now = Date.now();
  if (!data && error)
    return (
      <div role="alert">
        <EmptyState title="Couldn't load the Gelato station" body={errorText(error)} action={{ label: "Try again", onClick: () => void refetch() }} />
      </div>
    );
  if (!data)
    return (
      <div aria-busy="true">
        <span className="sr-only">Loading Gelato…</span>
      </div>
    );
  if (!station) return null;
  return (
    <>
      {station.gate && <GateBanner gate={station.gate} />}
      <GelatoSetupNeeded plugin={station.plugin} />
      {station.plugin.installed && station.plugin.enabled !== "off" && (
        <div className="gelato-grid">
          <SessionCard slug={slug} station={station} now={now} />
          <section className="gelato-areas" aria-labelledby="gelato-areas-title">
            <h2 id="gelato-areas-title">Dashboards</h2>
            <ul className="gelato-tiles">
              {station.areas.map((a) => (
                <AreaTile key={a.id} slug={slug} area={a} now={now} />
              ))}
            </ul>
          </section>
          <DraftsCard station={station} />
        </div>
      )}
    </>
  );
}

function Actions({ slug, primaryAsk }: { slug: string; primaryAsk: boolean }) {
  const openAsk = useGelatoUi((s) => s.openAsk);
  return (
    <>
      <button type="button" className="btn" onClick={() => void refreshAll(slug)}>
        Refresh all
      </button>
      <button type="button" className={primaryAsk ? "btn primary" : "btn"} onClick={() => openAsk({ text: "" })}>
        Ask Claude…
      </button>
      <button type="button" className="btn" title="Open Claude (Ctrl+`)" onClick={openClaude}>
        Open Claude
      </button>
    </>
  );
}

export function GelatoOverview() {
  const slug = useApp((s) => s.slug);
  const on = useGelatoOn(slug);
  const { data } = useGelato(slug, on);
  const station = stationOf(data);
  if (!slug) return null;
  if (data && !station) return <GelatoOff />;
  const ready = !!station && station.plugin.installed && station.plugin.enabled !== "off";
  const state = sessionState(station?.session, Date.now());
  return (
    <div className="view gelato-view">
      <PageHeader title="Gelato" actions={ready ? <Actions slug={slug} primaryAsk={state !== "signed-out" && state !== "expired"} /> : undefined} />
      <GelatoTabs />
      <div className="view-body">
        <Body slug={slug} />
      </div>
    </div>
  );
}
