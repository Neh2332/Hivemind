import { useEffect, useId, useRef, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { Failed, Loading } from "@/components/LoadState";
import { Segmented } from "@/components/Segmented";
import { PageHeader } from "@/components/shell/PageHeader";
import { timeAgo } from "@/lib/format";
import {
  AREAS,
  AREA_LOOK,
  AREA_TITLES,
  type AreaId,
  type AreaState,
  type GelatoArea as GelatoAreaData,
  type GelatoAreaSummary,
  type GelatoSection,
  type GelatoStation,
  type Look,
  PENDING_S,
  STALE_S,
  areaState,
  hm,
  refresh,
  stationOf,
  useGelato,
  useGelatoArea,
  useGelatoUi,
} from "@/lib/gelato";
import { errorText } from "@/lib/toast";
import { useApp } from "@/store";
import { Card } from "@/ui";
import { GelatoOff, GelatoSetupNeeded, GelatoStatus, GelatoTabs, openClaude } from "./GelatoStates";
import { ResultTable } from "./ResultTable";
import "./Gelato.css";
import "./GelatoArea.css";

const SECTION_LOOK: Record<GelatoSection["status"], Look> = {
  ok: { symbol: "✓", word: "OK", state: "ok" },
  error: { symbol: "✕", word: "Error", state: "fail" },
  skipped: { symbol: "○", word: "Skipped", state: "idle" },
  missing: { symbol: "○", word: "Not in the last result", state: "idle" },
};

const sectionLook = (status: string): Look => SECTION_LOOK[status as GelatoSection["status"]] ?? { symbol: "?", word: status || "Unknown", state: "idle" };

const titleOf = (a: GelatoAreaSummary) => AREA_TITLES[a.id] ?? a.title;

const rowCount = (a: GelatoAreaSummary) => a.sections.reduce((n, s) => n + (s.count ?? 0), 0);

const countText = (s: GelatoSection) => (s.count === null ? "" : `${s.count} ${s.count === 1 ? "row" : "rows"}${s.more ? ", more available" : ""}`);

const otherFacility = (area: GelatoAreaData, station: GelatoStation | null) => {
  const codes = (station?.session.sessions ?? []).flatMap((s) => (s.facility ? [s.facility.code] : []));
  return !!area.facility && codes.length > 0 && !codes.includes(area.facility.code);
};

interface Seen {
  state: AreaState;
  result: string;
}

const seenOf = (a: GelatoAreaSummary, now: number): Seen => ({ state: areaState(a, now), result: `${a.request_id}|${a.written_at}` });

function announcement(prev: Map<AreaId, Seen>, areas: GelatoAreaSummary[], now: number): string {
  const said: string[] = [];
  for (const a of areas) {
    const old = prev.get(a.id);
    if (!old) continue;
    const cur = seenOf(a, now);
    const n = rowCount(a);
    if (cur.state === "timed-out" && old.state !== "timed-out") said.push(`${titleOf(a)} refresh timed out`);
    else if ((cur.state === "fresh" || cur.state === "stale") && cur.result !== old.result) said.push(`${titleOf(a)} refreshed, ${n} ${n === 1 ? "row" : "rows"}`);
  }
  return said.join(". ");
}

function Announcer({ station, now }: { station: GelatoStation | null; now: number }) {
  const seen = useRef<Map<AreaId, Seen> | null>(null);
  const next = useRef("");
  const [message, setMessage] = useState({ text: "", turn: 0 });
  const key = (station?.areas ?? []).map((a) => `${a.id}|${areaState(a, now)}|${a.request_id}|${a.written_at}`).join("\n");
  useEffect(() => {
    if (!station) return;
    const prev = seen.current;
    seen.current = new Map(station.areas.map((a) => [a.id, seenOf(a, now)]));
    const said = prev ? announcement(prev, station.areas, now) : "";
    if (!said) return;
    next.current = said;
    setMessage((m) => ({ text: "", turn: m.turn + 1 }));
  }, [key]);
  useEffect(() => {
    if (!next.current) return;
    const frame = requestAnimationFrame(() => {
      const text = next.current;
      next.current = "";
      setMessage((m) => ({ ...m, text }));
    });
    return () => cancelAnimationFrame(frame);
  }, [message.turn]);
  return (
    <p className="sr-only gelato-announce" role="status" aria-live="polite">
      {message.text}
    </p>
  );
}

function StatusLine({ area, state, foreign }: { area: GelatoAreaData; state: AreaState; foreign: boolean }) {
  if (!area.written_at) return null;
  return (
    <>
      <p className="muted gelato-meta gelato-text gelato-area-line">
        Refreshed {hm(area.written_at)} ({timeAgo(area.written_at)})
        {area.facility && ` · ${area.facility.name} (${area.facility.code})`}
        {(state === "stale" || foreign) && (
          <>
            {" "}
            <GelatoStatus look={AREA_LOOK.stale} />
          </>
        )}
      </p>
      {foreign && area.facility && (
        <p className="gelato-chip gelato-text gelato-foreign">
          <span aria-hidden="true">!</span>
          <span>{`From facility ${area.facility.name} (${area.facility.code}), not your current one`}</span>
        </p>
      )}
    </>
  );
}

function Section({ section }: { section: GelatoSection }) {
  const titleId = useId();
  const look = sectionLook(section.status);
  return (
    <Card as="section" className="gelato-card gelato-section" aria-labelledby={titleId}>
      <div className="gelato-card-head">
        <h2 id={titleId} className="gelato-text">
          {section.title}
        </h2>
        <GelatoStatus look={look} />
        {countText(section) && <span className="muted gelato-meta">{countText(section)}</span>}
      </div>
      <p className="muted gelato-meta gelato-text">
        {section.skill} {section.command}
      </p>
      {section.note && <p className="gelato-text">{section.note}</p>}
      {section.status === "ok" && <ResultTable section={section} />}
    </Card>
  );
}

function Body({ slug, area, station, now }: { slug: string; area: AreaId; station: GelatoStation | null; now: number }) {
  const { data, error, refetch } = useGelatoArea(slug, area);
  const title = AREA_TITLES[area];
  if (!data && error) return <Failed title={`Couldn't load ${title}`} detail={errorText(error)} onRetry={() => void refetch()} />;
  if (!data) return <Loading what={title} />;
  const state = areaState(data, now);
  const foreign = otherFacility(data, station);
  const refreshButton = (
    <button type="button" className="btn" onClick={() => void refresh(slug, [area])}>
      Refresh
    </button>
  );
  return (
    <div className="gelato-area-body">
      {state === "error" && (
        <div className="gelato-banner gelato-text" role="alert">
          <p>
            <span aria-hidden="true">✕ </span>Couldn't read this result: {data.error}
          </p>
        </div>
      )}
      {state === "refreshing" && data.pending && (
        <div className="gelato-banner gelato-pending" role="status">
          <p>
            <span aria-hidden="true">↻ </span>Claude is reading this area (sent {hm(data.pending.sent_at)}). Gelato may ask you to approve a read-only sign-in in your browser.
          </p>
        </div>
      )}
      {state === "timed-out" && (
        <div className="gelato-banner" role="status">
          <p>
            <span aria-hidden="true">! </span>No answer after 15 minutes. Check the Claude terminal.
          </p>
          <button type="button" className="btn sm" title="Open Claude (Ctrl+`)" onClick={openClaude}>
            Open Claude
          </button>
          {refreshButton}
        </div>
      )}
      {!data.written_at && !data.pending && !data.error && (
        <EmptyState title="No data yet." body="Press Refresh and Claude reads this area with the Gelato skills." secondary={{ label: "Refresh", onClick: () => void refresh(slug, [area]) }} />
      )}
      {data.written_at && (
        <>
          <StatusLine area={data} state={state} foreign={foreign} />
          {data.sections.map((s) => (
            <Section key={s.id} section={s} />
          ))}
        </>
      )}
    </div>
  );
}

function Actions({ slug, area, busy }: { slug: string; area: AreaId; busy: boolean }) {
  const openAsk = useGelatoUi((s) => s.openAsk);
  return (
    <>
      <button type="button" className="btn primary" disabled={busy} onClick={() => void refresh(slug, [area])}>
        Refresh
      </button>
      <button type="button" className="btn" onClick={() => openAsk({ text: "", area })}>
        Ask about this area…
      </button>
    </>
  );
}

function useNow(areas: GelatoAreaSummary[]): number {
  const [now, setNow] = useState(() => Date.now());
  const due = areas
    .flatMap((a) => [a.pending ? (a.pending.sent_at + PENDING_S) * 1000 : NaN, Date.parse(a.written_at) + STALE_S * 1000])
    .filter((t) => t > now)
    .reduce((a, b) => Math.min(a, b), Infinity);
  useEffect(() => {
    if (due === Infinity) return;
    const t = setTimeout(() => setNow(Date.now()), due - Date.now() + 50);
    return () => clearTimeout(t);
  }, [due]);
  return now;
}

export function GelatoArea() {
  const slug = useApp((s) => s.slug);
  const area = useGelatoUi((s) => s.area);
  const { data } = useGelato(slug, true);
  const { data: areaData } = useGelatoArea(slug, area);
  const station = stationOf(data);
  const now = useNow([...(station?.areas ?? []), ...(areaData ? [areaData] : [])]);
  if (!slug) return null;
  if (data && !station) return <GelatoOff />;
  const ready = !station || (station.plugin.installed && station.plugin.enabled !== "off");
  const summary = (id: AreaId) => station?.areas.find((a) => a.id === id);
  const options = AREAS.map((id) => {
    const s = summary(id);
    return {
      value: id,
      label: (
        <span className="gelato-area-option">
          <span>{AREA_TITLES[id]}</span>
          {s && <GelatoStatus look={AREA_LOOK[areaState(s, now)]} />}
        </span>
      ),
    };
  });
  const busy = !!areaData && areaState(areaData, now) === "refreshing";
  return (
    <div className="view gelato-view gelato-area">
      <PageHeader title="Gelato dashboards" actions={ready ? <Actions slug={slug} area={area} busy={busy} /> : undefined} />
      <GelatoTabs />
      <div className="view-body">
        {station && <GelatoSetupNeeded plugin={station.plugin} />}
        {ready && (
          <>
            <Segmented label="Area" className="gelato-area-switch" options={options} value={area} onChange={(next) => useGelatoUi.setState({ area: next })} />
            <Announcer station={station} now={now} />
            <Body slug={slug} area={area} station={station} now={now} />
          </>
        )}
      </div>
    </div>
  );
}
