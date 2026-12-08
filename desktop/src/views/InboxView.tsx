import { type ReactNode, useState } from "react";
import { approvalAsk, decide } from "@/components/ApprovalWatcher";
import { PageHeader } from "@/components/shell/PageHeader";
import { goToView } from "@/lib/focus";
import { timeAgo } from "@/lib/format";
import { api, ws } from "@/lib/api";
import { keysFor, useSecurity } from "@/lib/queries";
import { type ReviewItem, useReviewItems, useReviewNav } from "@/lib/review";
import { run } from "@/lib/toast";
import type { SecurityItem } from "@/lib/types";
import { useApp } from "@/store";
import { ApprovalCard, Button, Card, SegmentedControl, StatusPill } from "@/ui";
import { EmptyCard } from "./EmptyCard";
import { SecurityView } from "./SecurityView";
import "./InboxView.css";

type Filter = "waiting" | "all" | "handled";
type Tab = Filter | "security";

const NEEDS_KIND: Record<string, string> = { log: "Needs you", approval: "Approval", plan: "Plan sign-off", attention: "Needs attention", paused: "Paused" };

function Entry({ title, meta, body, pill, children }: { title: string; meta: string; body?: string; pill: ReactNode; children?: ReactNode }) {
  return (
    <Card as="li" small className="inbox-item">
      <div className="inbox-head">
        <h2 className="inbox-title">{title}</h2>
        {pill}
      </div>
      <p className="inbox-meta">{meta}</p>
      {body && <p className="inbox-body selectable">{body}</p>}
      {children && <div className="inbox-actions">{children}</div>}
    </Card>
  );
}

function ReviewEntry({ slug, item }: { slug: string; item: ReviewItem }) {
  const open = (label: string) => (
    <Button size="sm" onClick={() => useReviewNav.getState().open(item.key)}>
      {label}
    </Button>
  );
  if (item.kind === "approval") {
    const a = item.a;
    return (
      <li className="inbox-item">
        <ApprovalCard
          well
          title={approvalAsk(a)}
          command={a.detail}
          onApprove={() => void decide(slug, a, "approve")}
          onSecondary={() => void decide(slug, a, "reject")}
        />
      </li>
    );
  }
  if (item.kind === "needs")
    return (
      <Entry title={item.text} meta={`${NEEDS_KIND[item.source] ?? "Needs you"}${item.task ? ` · task #${item.task}` : ""}`} pill={<StatusPill status="needs-you" />}>
        {open("Open Review")}
      </Entry>
    );
  return (
    <Entry
      title={item.t.title}
      meta={`${item.kind === "plan" ? "Plan sign-off" : "Ready to review"} · task #${item.t.id} · ${timeAgo(item.t.created)}`}
      pill={<StatusPill status={item.kind === "plan" ? "needs-you" : "in-review"} />}
    >
      {open(item.kind === "plan" ? "Open plan" : "Open review")}
    </Entry>
  );
}

function FlagEntry({ flag }: { flag: SecurityItem }) {
  const open = flag.status === "open";
  return (
    <Entry
      title={`Security flag: ${(flag.kind ?? "flagged item").replace(/_/g, " ")}`}
      meta={[flag.source, flag.agent, timeAgo(flag.ts)].filter(Boolean).join(" · ")}
      body={flag.detail}
      pill={<StatusPill status={open ? "needs-you" : "done"} label={open ? "Open" : flag.status === "quarantined" ? "Quarantined" : "Allowed"} />}
    >
      {open && (
        <Button size="sm" onClick={() => goToView("security")}>
          Allow or quarantine
        </Button>
      )}
    </Entry>
  );
}

const EMPTY: Record<Filter, [string, string]> = {
  waiting: ["Nothing is waiting on you", "Approvals, plans to sign off, code to review and security flags show up here as they come in."],
  all: ["Nothing here yet", "Approvals, reviews and security flags show up here as they come in."],
  handled: ["Nothing handled yet", "Only security flags report a handled state (allowed or quarantined). Answered approvals and finished reviews leave the list."],
};

export function InboxView() {
  const slug = useApp((s) => s.slug)!;
  const view = useApp((s) => s.view);
  const setView = useApp((s) => s.setView);
  const [filter, setFilter] = useState<Filter>("waiting");
  const items = useReviewItems(slug);
  const { data: security } = useSecurity(slug);
  const flags = (security ?? []).slice().reverse();
  const openFlags = flags.filter((f) => f.status === "open");
  const handledFlags = flags.filter((f) => f.status !== "open" && !f.cleared);
  const [clearing, setClearing] = useState(false);
  const clearHandled = async () => {
    setClearing(true);
    try {
      await run(() => api().post(`${ws(slug)}/security/clear`), { failed: "Couldn't clear the handled flags", invalidate: keysFor(slug, "security") });
    } finally {
      setClearing(false);
    }
  };
  const waiting = items.length + openFlags.length;
  const tab: Tab = view === "security" ? "security" : filter;

  const tabs = (
    <div className="view-tabs">
      <SegmentedControl<Tab>
        label="Inbox sections"
        compact
        value={tab}
        onChange={(t) => {
          if (t === "security") setView("security");
          else {
            setFilter(t);
            setView("inbox");
          }
        }}
        options={[
          { value: "waiting", label: "Waiting", count: waiting },
          { value: "all", label: "All", count: waiting + handledFlags.length },
          { value: "handled", label: "Handled", count: handledFlags.length },
          { value: "security", label: "Security" },
        ]}
      />
    </div>
  );

  if (view === "security") return <SecurityView title="Inbox" tabs={tabs} />;

  const showWaiting = filter !== "handled";
  const showHandled = filter !== "waiting";
  const empty = (showWaiting ? waiting : 0) + (showHandled ? handledFlags.length : 0) === 0;

  return (
    <div className="view">
      <PageHeader
        title="Inbox"
        subtitle={`${waiting} waiting on you`}
        actions={
          showHandled && handledFlags.length > 0 ? (
            <Button size="sm" onClick={() => void clearHandled()} disabled={clearing} title="Hide allowed and quarantined flags here. The Security tab keeps the full log.">
              Clear handled
            </Button>
          ) : undefined
        }
      />
      {tabs}
      <div className="view-body wide">
        {empty ? (
          <EmptyCard title={EMPTY[filter][0]} body={EMPTY[filter][1]} />
        ) : (
          <ul className="inbox-list" aria-label="Inbox items">
            {showWaiting && items.map((it) => <ReviewEntry key={it.key} slug={slug} item={it} />)}
            {showWaiting && openFlags.map((f) => <FlagEntry key={f.id} flag={f} />)}
            {showHandled && handledFlags.map((f) => <FlagEntry key={f.id} flag={f} />)}
          </ul>
        )}
      </div>
    </div>
  );
}
