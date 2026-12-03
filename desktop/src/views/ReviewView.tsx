import { PageHeader } from "@/components/shell/PageHeader";
import { useQuery } from "@tanstack/react-query";
import { Check, CheckCheck, CircleAlert, FileCode2, ScrollText, ShieldQuestion, Sparkles } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { alwaysLabel, ApprovalDetails, decide } from "@/components/ApprovalWatcher";
import { type DiffLine, DiffView, lineNo, lineSide, parseDiff } from "@/components/DiffView";
import { Markdown } from "@/components/Markdown";
import { CommentBox, Conversation, FinishReview, Thread } from "@/components/ReviewComments";
import { api, ws } from "@/lib/api";
import { useRoving } from "@/lib/roving";
import { emit } from "@/lib/bus";
import { STATUS_LABEL, timeAgo } from "@/lib/format";
import { taskKeys, useOverview, useTask } from "@/lib/queries";
import { type ReviewItem, useReviewItems, useReviewNav } from "@/lib/review";
import { confirmApprove, postComment, submitReview, threads, useComments } from "@/lib/reviews";
import { run } from "@/lib/toast";
import type { ReviewComment, TaskSummary } from "@/lib/types";
import { useApp } from "@/store";
import { Button, Card, DiffHunk, SegmentedTabs } from "@/ui";
import { useShallow } from "zustand/react/shallow";
import "./ReviewView.css";

type Item = ReviewItem;

type NeedsItem = Extract<Item, { kind: "needs" }>;

interface DiffInfo {
  mode: "branch" | "working" | "none";
  base?: string;
  branch?: string;
  files: { path: string; added: number; removed: number }[];
  error: string;
}

function verdict(word: string, value: string) {
  const [symbol, tone] = value === "PASS" ? ["✓", "success"] : value ? ["✗", "danger"] : ["○", ""];
  return (
    <span className={`badge ${tone}`}>
      {symbol} {word} {value || "pending"}
    </span>
  );
}

interface Draft {
  path: string;
  side: "old" | "new";
  line: number;
  line_text: string;
}

function PlanPane({ t, slug }: { t: TaskSummary; slug: string }) {
  const { data } = useTask(slug, t.id);
  const { data: comments } = useComments(slug, t.id);
  const [tab, setTab] = useState<"plan" | "conversation">("plan");
  return (
    <>
      <div className="review-actions">
        <h2 className="review-title">
          Plan for #{t.id} {t.title}
        </h2>
        {verdict("plan review", t.plan_review)}
        <FinishReview slug={slug} t={t} target="plan" branchMode={false} />
        <Button variant={comments?.pending ? "ghost" : "primary"} onClick={() => void submitReview(slug, t.id, { event: "approve", body: "", target: "plan", override: false })}>
          <Check size={14} /> Approve plan
        </Button>
      </div>
      <SegmentedTabs
        label="Plan review"
        className="review-tabs"
        panelClassName="review-scroll pad"
        value={tab}
        onChange={setTab}
        options={[
          { value: "plan", label: "Plan" },
          { value: "conversation", label: `Conversation (${(comments?.open ?? 0) + (comments?.pending ?? 0)})` },
        ]}
      >
        {tab === "conversation" ? (
          <Conversation slug={slug} t={t} target="plan" />
        ) : data?.plan ? (
          <Markdown text={data.plan} />
        ) : (
          <div className="muted">The plan file isn't written yet.</div>
        )}
      </SegmentedTabs>
    </>
  );
}

export function approvalMessage(items: NeedsItem[]): string {
  const parts = items.map((i) => (i.line ? `task ${i.task}: ${i.line.trim()}` : i.text));
  if (parts.length === 1) return `Approved: ${parts[0]}. Go with the recommended option.`;
  return `Approved ${parts.length} items: ${parts.map((p, n) => `(${n + 1}) ${p}`).join(" ")}. Go with the recommended option for each.`;
}

async function resolveLine(slug: string, i: NeedsItem): Promise<boolean> {
  const res = await run(() => api().post(`${ws(slug)}/tasks/${i.task}/needs/resolve`, { line: i.line }), { failed: `Couldn't resolve the item on task #${i.task}`, invalidate: taskKeys(slug) });
  return res !== undefined;
}

async function approveNeeds(slug: string, i: NeedsItem): Promise<void> {
  if (i.line && !(await resolveLine(slug, i))) return;
  emit("terminal:send", { text: approvalMessage([i]), submit: true });
}

async function approveAllNeeds(slug: string, items: NeedsItem[]): Promise<void> {
  const done: NeedsItem[] = [];
  await run(
    async () => {
      for (const i of items) {
        await api().post(`${ws(slug)}/tasks/${i.task}/needs/resolve`, { line: i.line });
        done.push(i);
      }
    },
    { success: `Approved ${items.length} item${items.length === 1 ? "" : "s"}.`, failed: "Couldn't approve every waiting item", invalidate: taskKeys(slug) },
  );
  if (done.length) emit("terminal:send", { text: approvalMessage(done), submit: true });
}

export function pickDiffFile(current: string | null, files: { path: string }[] | undefined): string | null {
  if (current && files?.some((f) => f.path === current)) return current;
  return files?.[0]?.path ?? null;
}

interface HunkData {
  range: string;
  lines: DiffLine[];
}

export function hunksOf(lines: DiffLine[]): HunkData[] {
  const out: HunkData[] = [];
  for (const l of lines) {
    if (l.kind === "meta") continue;
    if (l.kind === "hunk") out.push({ range: l.text, lines: [] });
    else {
      if (!out.length) out.push({ range: "Changes", lines: [] });
      out[out.length - 1].lines.push(l);
    }
  }
  return out;
}

function ReviewDiff({ diff, empty, onComment, below }: { diff: string; empty: string; onComment?: (l: DiffLine) => void; below: (l: DiffLine) => ReactNode }) {
  const split = useApp((s) => s.diffStyle) === "split";
  const hunks = useMemo(() => hunksOf(parseDiff(diff ?? "")), [diff]);
  if (split || !diff?.trim()) return <DiffView diff={diff} empty={empty} onComment={onComment} below={below} />;
  return (
    <div className="review-hunks selectable" data-scroll-2d="">
      {hunks.map((h, i) => (
        <DiffHunk key={i} range={h.range} lines={h.lines} onComment={onComment} below={below} />
      ))}
    </div>
  );
}

function CodePane({ t, slug }: { t: TaskSummary; slug: string }) {
  const { data: diff, refetch } = useQuery({
    queryKey: ["task-diff", slug, t.id],
    queryFn: () => api().get<DiffInfo>(`${ws(slug)}/tasks/${t.id}/diff`),
  });
  const [file, setFile] = useState<string | null>(null);
  useEffect(() => setFile((cur) => pickDiffFile(cur, diff?.files)), [diff]);
  const { data: fileDiff, isFetching } = useQuery({
    queryKey: ["task-diff-file", slug, t.id, file],
    queryFn: () => api().get<{ diff: string }>(`${ws(slug)}/tasks/${t.id}/diff/file?path=${encodeURIComponent(file!)}`),
    enabled: !!file,
  });

  const { data: comments } = useComments(slug, t.id);
  const [tab, setTab] = useState<"files" | "conversation">("files");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const texts = useRef<Record<string, string>>({});
  const [focus, setFocus] = useState<string | null>(null);
  const filesRef = useRef<HTMLUListElement>(null);
  const { onKeyDown: onFilesKey } = useRoving(filesRef, { orientation: "vertical", selector: ".review-file" });
  const branchMode = diff?.mode === "branch";
  const pending = comments?.pending ?? 0;

  useEffect(() => {
    if (!focus || tab !== "files") return;
    const el = document.getElementById(`comment-${focus}`);
    if (!el) return;
    el.scrollIntoView?.({ block: "center" });
    setFocus(null);
  }, [focus, tab, fileDiff, comments]);

  const approve = async () => {
    const r = await confirmApprove(t, branchMode, diff?.base);
    if (r.ok) await submitReview(slug, t.id, { event: "approve", body: "", target: "code", override: r.override });
  };
  const total = diff?.files.reduce((n, f) => n + f.added + f.removed, 0) ?? 0;

  const fileThreads = useMemo(
    () => threads(comments?.comments ?? []).filter((x) => x.root.target === "code" && x.root.path === file && x.root.line !== null),
    [comments, file],
  );
  const outdated = fileThreads.filter((x) => x.root.outdated);
  const byLine = useMemo(() => {
    const m = new Map<string, typeof fileThreads>();
    for (const x of fileThreads) {
      if (x.root.outdated) continue;
      const k = `${x.root.side}:${x.root.line}`;
      m.set(k, [...(m.get(k) ?? []), x]);
    }
    return m;
  }, [fileThreads]);

  const draft = file ? drafts[file] : undefined;
  const draftKey = (d: Draft) => `${d.path}|${d.side}:${d.line}`;
  const clearDraft = (d: Draft) => {
    delete texts.current[draftKey(d)];
    setDrafts((cur) => {
      const next = { ...cur };
      delete next[d.path];
      return next;
    });
  };
  const postDraft = async (d: Draft, body: string, asReview: boolean) => {
    const ok = await postComment(slug, t.id, { target: "code", path: d.path, line: d.line, side: d.side, line_text: d.line_text, body, pending: asReview });
    if (ok) clearDraft(d);
    return ok;
  };
  const onComment = (l: DiffLine) => {
    const line = lineNo(l);
    if (file && line !== undefined) setDrafts((cur) => ({ ...cur, [file]: { path: file, side: lineSide(l), line, line_text: Array.from(l.text).slice(0, 2000).join("") } }));
  };
  const threadView = (x: (typeof fileThreads)[number]) => <Thread key={x.root.id} slug={slug} tid={t.id} root={x.root} replies={x.replies} />;
  const below = (l: DiffLine) => {
    const k = `${lineSide(l)}:${lineNo(l)}`;
    const here = byLine.get(k);
    const box = draft && `${draft.side}:${draft.line}` === k ? draft : null;
    if (!here && !box) return null;
    return (
      <>
        {here?.map(threadView)}
        {box && (
          <CommentBox
            key={draftKey(box)}
            label={`New comment on ${box.side === "old" ? "removed " : ""}line ${box.line}`}
            initial={texts.current[draftKey(box)] ?? ""}
            onChange={(v) => {
              texts.current[draftKey(box)] = v;
            }}
            onCancel={() => clearDraft(box)}
            actions={[
              { label: "Add single comment", run: (body) => postDraft(box, body, false) },
              { label: pending ? "Add review comment" : "Start a review", primary: true, run: (body) => postDraft(box, body, true) },
            ]}
          />
        )}
      </>
    );
  };
  const openComment = (c: ReviewComment) => {
    setTab("files");
    setFile(c.path);
    setFocus(c.id);
  };

  return (
    <>
      <div className="review-actions">
        <h2 className="review-title">
          #{t.id} {t.title}
        </h2>
        {verdict("review", t.verdict)}
        <Button onClick={() => emit("terminal:send", { text: `Look at the current diff for Hivemind task #${t.id} and fix any problems you find.`, submit: true })}>
          <Sparkles size={14} /> Ask Claude to check
        </Button>
        <FinishReview slug={slug} t={t} target="code" branchMode={branchMode} base={diff?.base} />
        <Button variant={t.verdict === "PASS" && !pending ? "primary" : "ghost"} onClick={() => void approve()}>
          <CheckCheck size={14} /> {t.verdict === "PASS" ? (branchMode ? "Merge and approve" : "Approve") : "Approve anyway"}
        </Button>
      </div>
      <SegmentedTabs
        label="Code review"
        className="review-tabs"
        panelClassName={tab === "conversation" ? "review-scroll pad" : "review-code"}
        value={tab}
        onChange={setTab}
        options={[
          { value: "files", label: `Files changed (${diff?.files.length ?? 0})` },
          { value: "conversation", label: `Conversation (${(comments?.open ?? 0) + pending})` },
        ]}
      >
        {tab === "conversation" ? (
          <Conversation slug={slug} t={t} target="code" onOpen={openComment} />
        ) : (
          <>
            <div className="review-files">
              <div className="hint review-files-head">
                {diff?.mode === "branch" ? `${diff.branch} vs ${diff.base}` : diff?.mode === "working" ? "Uncommitted changes in the workspace" : ""}
                {total ? ` · ${diff?.files.length} files` : ""}
              </div>
              {diff?.error && (
                <div className="review-error" role="alert">
                  <span>Couldn't load the changes. {diff.error}</span>
                  <Button size="sm" onClick={() => void refetch()}>
                    Try again
                  </Button>
                </div>
              )}
              <ul ref={filesRef} className="review-rows" aria-label="Files changed" onKeyDown={onFilesKey}>
                {diff?.files.map((f) => (
                  <li key={f.path}>
                    <button className={`list-item review-file ${file === f.path ? "active" : ""}`} aria-current={file === f.path ? "true" : undefined} onClick={() => setFile(f.path)} title={f.path}>
                      <FileCode2 size={13} className="muted" aria-hidden="true" />
                      <span className="truncate grow mono review-path">{f.path}</span>
                      <span className="diffstat">
                        <span className="add">
                          +{f.added}
                          <span className="sr-only"> added</span>
                        </span>{" "}
                        <span className="del">
                          -{f.removed}
                          <span className="sr-only"> removed</span>
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
            <div className="review-diff">
              {outdated.length > 0 && (
                <div className="outdated-block">
                  <div className="outdated-title">Outdated comments on this file ({outdated.length})</div>
                  {outdated.map(threadView)}
                </div>
              )}
              {isFetching && !fileDiff ? (
                <div className="review-loading" aria-busy="true">
                  <span className="sr-only">Loading the diff…</span>
                  <div className="spinner" />
                </div>
              ) : (
                <ReviewDiff diff={fileDiff?.diff ?? ""} empty={diff?.files.length ? "Pick a file." : "No changes to show."} onComment={file ? onComment : undefined} below={below} />
              )}
            </div>
          </>
        )}
      </SegmentedTabs>
    </>
  );
}

export function ReviewView() {
  const slug = useApp((s) => s.slug)!;
  const { showTask, setView } = useApp(useShallow((s) => ({ showTask: s.showTask, setView: s.setView })));
  const { data: ov } = useOverview(slug);
  const [selected, setSelected] = useState<string | null>(() => useReviewNav.getState().key);
  useEffect(() => {
    useReviewNav.getState().clear();
  }, []);
  const items = useReviewItems(slug);
  const listRef = useRef<HTMLDivElement>(null);
  const { onKeyDown: onListKey } = useRoving(listRef, { orientation: "vertical", selector: ".review-row" });

  const current = items.find((i) => i.key === selected) ?? items[0] ?? null;
  const logItems = items.filter((i): i is NeedsItem => i.kind === "needs" && i.source === "log");

  const groups: [Item["kind"], string, typeof ShieldQuestion][] = [
    ["approval", "Approvals", ShieldQuestion],
    ["plan", "Plans to approve", ScrollText],
    ["code", "Code to review", FileCode2],
    ["needs", "Waiting for you", CircleAlert],
  ];

  return (
    <div className="view">
      <PageHeader
        title="Review"
        subtitle={items.length ? `${items.length} waiting for you` : "Nothing waiting"}
        actions={
          ov &&
          ov.open_security > 0 && (
            <Button size="lg" className="review-security" onClick={() => setView("security")}>
              {ov.open_security} security item{ov.open_security === 1 ? "" : "s"}
            </Button>
          )
        }
      />
      <div className="review">
        <div ref={listRef} className="review-list" role="region" aria-label="Waiting items" onKeyDown={onListKey}>
          {items.length === 0 && (
            <EmptyState
              icon={<CheckCheck size={22} />}
              title="All clear"
              body="Approvals, plans and finished work show up here when Claude needs you."
              action={{ label: "Open the board", keys: "Ctrl+2", onClick: () => setView("board") }}
            />
          )}
          {groups.map(([kind, label, Icon]) => {
            const rows = items.filter((i) => i.kind === kind);
            if (!rows.length) return null;
            return (
              <section key={kind} className="review-group" aria-labelledby={`review-group-${kind}`}>
                <div className="review-group-head">
                  <h2 id={`review-group-${kind}`} className="section-title">
                    {label} <span className="badge">{rows.length}</span>
                  </h2>
                  {kind === "needs" && logItems.length > 0 && (
                    <Button size="sm" onClick={() => void approveAllNeeds(slug, logItems)} title="Approve every waiting log item and tell Claude in one message">
                      <CheckCheck size={13} aria-hidden="true" /> Approve all
                    </Button>
                  )}
                </div>
                <ul className="review-rows">
                  {rows.map((i) => (
                    <li key={i.key}>
                      <button
                        className={`list-item review-row ${current?.key === i.key ? "active" : ""}`}
                        aria-current={current?.key === i.key ? "true" : undefined}
                        onClick={() => setSelected(i.key)}
                      >
                        <Icon size={14} className={kind === "approval" ? "warn-icon" : "muted"} aria-hidden="true" />
                        <span className="grow review-row-text">
                          {i.kind === "approval" && (
                            <>
                              <span className="truncate">
                                <b>{i.a.agent ?? "manager"}</b> · {i.a.tool}
                              </span>
                              <span className="muted truncate mono review-row-meta">{i.a.detail}</span>
                            </>
                          )}
                          {(i.kind === "plan" || i.kind === "code") && (
                            <>
                              <span className="truncate">
                                #{i.t.id} {i.t.title}
                              </span>
                              <span className="muted review-row-meta">
                                {STATUS_LABEL[i.t.status]}
                                {i.t.verdict ? ` · review ${i.t.verdict}` : ""}
                              </span>
                            </>
                          )}
                          {i.kind === "needs" && <span className="truncate">{i.text}</span>}
                        </span>
                        {i.kind === "approval" && <span className="muted review-row-meta">{timeAgo(i.a.ts as string)}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
        <Card as="div" className="review-detail">
          {current?.kind === "approval" && (
            <>
              <div className="review-actions">
                <h2 className="review-title grow">Approve this action?</h2>
                <Button className="review-deny" onClick={() => void decide(slug, current.a, "reject")}>
                  Deny
                </Button>
                <Button onClick={() => void decide(slug, current.a, "approve", true)}>{alwaysLabel(current.a)}</Button>
                <Button variant="primary" onClick={() => void decide(slug, current.a, "approve")}>
                  Approve
                </Button>
              </div>
              <div className="review-scroll pad col review-stack">
                <ApprovalDetails a={current.a} />
              </div>
            </>
          )}
          {current?.kind === "plan" && <PlanPane key={current.key} t={current.t} slug={slug} />}
          {current?.kind === "code" && <CodePane key={current.key} t={current.t} slug={slug} />}
          {current?.kind === "needs" && (
            <div className="review-needs col">
              <h2 className="review-title">Waiting for you</h2>
              <div className="selectable">{current.line ? `task ${current.task}: ${current.line.trim()}` : current.text}</div>
              <div className="row">
                {current.task && (
                  <Button
                    onClick={() => {
                      setView("board");
                      showTask(current.task);
                    }}
                  >
                    Open task #{current.task}
                  </Button>
                )}
                {(current.source === "log" || current.source === "attention" || current.source === "paused") && (
                  <Button variant="primary" onClick={() => void approveNeeds(slug, current)}>
                    <Check size={14} /> Approve
                  </Button>
                )}
                {current.source === "log" && (
                  <Button onClick={() => void resolveLine(slug, current)}>Dismiss</Button>
                )}
                <Button variant={current.source === "approval" || current.source === "plan" ? "primary" : "ghost"} onClick={() => emit("terminal:focus")}>
                  Answer in Claude
                </Button>
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
