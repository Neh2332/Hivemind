import { PageHeader } from "@/components/shell/PageHeader";
import { useQuery } from "@tanstack/react-query";
import { Check, CheckCheck, CircleAlert, FileCode2, ScrollText, ShieldQuestion, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { alwaysLabel, ApprovalDetails, decide, isInteractive, isQuestion } from "@/components/ApprovalWatcher";
import { type DiffLine, DiffView, lineNo, lineSide } from "@/components/DiffView";
import { Markdown } from "@/components/Markdown";
import { CommentBox, Conversation, FinishReview, Thread } from "@/components/ReviewComments";
import { api, ws } from "@/lib/api";
import { emit } from "@/lib/bus";
import { STATUS_LABEL, timeAgo } from "@/lib/format";
import { taskKeys, useOverview, useTask } from "@/lib/queries";
import { type ReviewItem, useReviewItems } from "@/lib/review";
import { confirmApprove, postComment, submitReview, threads, useComments } from "@/lib/reviews";
import { run } from "@/lib/toast";
import type { ReviewComment, TaskSummary } from "@/lib/types";
import { useApp } from "@/store";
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
        <b className="grow truncate">
          Plan for #{t.id} {t.title}
        </b>
        <span className={`badge ${t.plan_review === "PASS" ? "success" : t.plan_review ? "danger" : ""}`}>plan review {t.plan_review || "pending"}</span>
        <FinishReview slug={slug} t={t} target="plan" branchMode={false} />
        <button className="btn primary" onClick={() => void submitReview(slug, t.id, { event: "approve", body: "", target: "plan", override: false })}>
          <Check size={14} /> Approve plan
        </button>
      </div>
      <div className="review-tabs">
        <button className={tab === "plan" ? "active" : ""} onClick={() => setTab("plan")}>
          Plan
        </button>
        <button className={tab === "conversation" ? "active" : ""} onClick={() => setTab("conversation")}>
          Conversation ({(comments?.open ?? 0) + (comments?.pending ?? 0)})
        </button>
      </div>
      <div className="review-scroll pad">
        {tab === "conversation" ? (
          <Conversation slug={slug} t={t} target="plan" />
        ) : data?.plan ? (
          <Markdown text={data.plan} />
        ) : (
          <div className="muted">The plan file isn't written yet.</div>
        )}
      </div>
    </>
  );
}

export function approvalMessage(items: NeedsItem[]): string {
  const parts = items.map((i) => (i.line ? `task ${i.task}: ${i.line.trim()}` : i.text));
  if (parts.length === 1) return `Approved: ${parts[0]}. Go with the recommended option.`;
  return `Approved ${parts.length} items: ${parts.map((p, n) => `(${n + 1}) ${p}`).join(" ")}. Go with the recommended option for each.`;
}

async function resolveLine(slug: string, i: NeedsItem): Promise<boolean> {
  const res = await run(() => api().post(`${ws(slug)}/tasks/${i.task}/needs/resolve`, { line: i.line }), { invalidate: taskKeys(slug) });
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
    { success: `Approved ${items.length} item${items.length === 1 ? "" : "s"}.`, invalidate: taskKeys(slug) },
  );
  if (done.length) emit("terminal:send", { text: approvalMessage(done), submit: true });
}

export function pickDiffFile(current: string | null, files: { path: string }[] | undefined): string | null {
  if (current && files?.some((f) => f.path === current)) return current;
  return files?.[0]?.path ?? null;
}

function CodePane({ t, slug }: { t: TaskSummary; slug: string }) {
  const { data: diff } = useQuery({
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
        <b className="grow truncate">
          #{t.id} {t.title}
        </b>
        <span className={`badge ${t.verdict === "PASS" ? "success" : t.verdict ? "danger" : ""}`}>review {t.verdict || "pending"}</span>
        <button className="btn ghost" onClick={() => emit("terminal:send", { text: `Look at the current diff for Hivemind task #${t.id} and fix any problems you find.`, submit: true })}>
          <Sparkles size={14} /> Ask Claude to check
        </button>
        <FinishReview slug={slug} t={t} target="code" branchMode={branchMode} base={diff?.base} />
        <button className={`btn ${t.verdict === "PASS" ? "primary" : ""}`} onClick={() => void approve()}>
          <CheckCheck size={14} /> {t.verdict === "PASS" ? (branchMode ? "Merge and approve" : "Approve") : "Approve anyway"}
        </button>
      </div>
      <div className="review-tabs">
        <button className={tab === "files" ? "active" : ""} onClick={() => setTab("files")}>
          Files changed ({diff?.files.length ?? 0})
        </button>
        <button className={tab === "conversation" ? "active" : ""} onClick={() => setTab("conversation")}>
          Conversation ({(comments?.open ?? 0) + pending})
        </button>
      </div>
      {tab === "conversation" ? (
        <div className="review-scroll pad">
          <Conversation slug={slug} t={t} target="code" onOpen={openComment} />
        </div>
      ) : (
        <div className="review-code">
          <div className="review-files">
            <div className="hint" style={{ padding: "8px 10px" }}>
              {diff?.mode === "branch" ? `${diff.branch} vs ${diff.base}` : diff?.mode === "working" ? "Uncommitted changes in the workspace" : ""}
              {total ? ` · ${diff?.files.length} files` : ""}
            </div>
            {diff?.error && <div className="muted pad">{diff.error}</div>}
            {diff?.files.map((f) => (
              <div key={f.path} className={`list-item ${file === f.path ? "active" : ""}`} onClick={() => setFile(f.path)} title={f.path}>
                <FileCode2 size={13} className="muted" />
                <span className="truncate grow mono" style={{ fontSize: 12 }}>
                  {f.path}
                </span>
                <span className="diffstat">
                  <span className="add">+{f.added}</span> <span className="del">-{f.removed}</span>
                </span>
              </div>
            ))}
          </div>
          <div className="review-diff">
            {outdated.length > 0 && (
              <div className="outdated-block">
                <div className="outdated-title">Outdated comments on this file ({outdated.length})</div>
                {outdated.map(threadView)}
              </div>
            )}
            {isFetching && !fileDiff ? (
              <div className="spinner" style={{ margin: 16 }} />
            ) : (
              <DiffView diff={fileDiff?.diff ?? ""} empty={diff?.files.length ? "Pick a file." : "No changes to show."} onComment={file ? onComment : undefined} below={below} />
            )}
          </div>
        </div>
      )}
    </>
  );
}

export function ReviewView() {
  const slug = useApp((s) => s.slug)!;
  const { showTask, setView } = useApp(useShallow((s) => ({ showTask: s.showTask, setView: s.setView })));
  const { data: ov } = useOverview(slug);
  const [selected, setSelected] = useState<string | null>(null);
  const items = useReviewItems(slug);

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
        actions={
          <>
            <span className="muted">{items.length ? `${items.length} waiting for you` : "Nothing waiting"}</span>
            <div className="grow" />
            {ov && ov.open_security > 0 && (
              <button className="btn danger" onClick={() => setView("security")}>
                {ov.open_security} security item{ov.open_security === 1 ? "" : "s"}
              </button>
            )}
          </>
        }
      />
      <div className="review">
        <div className="review-list">
          {items.length === 0 && (
            <div className="empty">
              <CheckCheck size={22} color="var(--success)" />
              <h2>All clear</h2>
              <p>Approvals, plans and finished work show up here when Claude needs you.</p>
            </div>
          )}
          {groups.map(([kind, label, Icon]) => {
            const rows = items.filter((i) => i.kind === kind);
            if (!rows.length) return null;
            return (
              <div key={kind} className="review-group">
                <h3 className="section-title">
                  {label} <span className="badge">{rows.length}</span>
                  {kind === "needs" && logItems.length > 0 && (
                    <>
                      <span className="grow" />
                      <button className="btn sm" onClick={() => void approveAllNeeds(slug, logItems)} title="Approve every waiting log item and tell Claude in one message">
                        <CheckCheck size={13} /> Approve all
                      </button>
                    </>
                  )}
                </h3>
                {rows.map((i) => (
                  <div key={i.key} className={`list-item ${current?.key === i.key ? "active" : ""}`} onClick={() => setSelected(i.key)}>
                    <Icon size={14} className={kind === "approval" ? "warn-icon" : "muted"} />
                    <div className="grow" style={{ minWidth: 0 }}>
                      {i.kind === "approval" && (
                        <>
                          <div className="truncate">
                            <b>{i.a.agent ?? "manager"}</b> · {i.a.tool}
                          </div>
                          <div className="muted truncate mono" style={{ fontSize: 11 }}>
                            {i.a.detail}
                          </div>
                        </>
                      )}
                      {(i.kind === "plan" || i.kind === "code") && (
                        <>
                          <div className="truncate">
                            #{i.t.id} {i.t.title}
                          </div>
                          <div className="muted" style={{ fontSize: 11 }}>
                            {STATUS_LABEL[i.t.status]}
                            {i.t.verdict ? ` · review ${i.t.verdict}` : ""}
                          </div>
                        </>
                      )}
                      {i.kind === "needs" && <div className="truncate">{i.text}</div>}
                    </div>
                    {i.kind === "approval" && <span className="muted" style={{ fontSize: 11 }}>{timeAgo(i.a.ts as string)}</span>}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
        <div className="review-detail">
          {current?.kind === "approval" && (
            <>
              <div className="review-actions">
                <b className="grow">Approve this action?</b>
                <button className="btn danger" onClick={() => void decide(slug, current.a, "reject")}>
                  Deny
                </button>
                {!isInteractive(current.a) && (
                  <button className="btn" onClick={() => void decide(slug, current.a, "approve", true)}>
                    {alwaysLabel(current.a)}
                  </button>
                )}
                {isQuestion(current.a) ? (
                  <button className="btn primary" onClick={() => void decide(slug, current.a, "pass")} title="Leave it for Claude's own dialog in the terminal">
                    Answer in terminal
                  </button>
                ) : (
                  <button className="btn primary" onClick={() => void decide(slug, current.a, "approve")}>
                    Approve
                  </button>
                )}
              </div>
              <div className="review-scroll pad col" style={{ gap: 12 }}>
                <ApprovalDetails a={current.a} />
              </div>
            </>
          )}
          {current?.kind === "plan" && <PlanPane key={current.key} t={current.t} slug={slug} />}
          {current?.kind === "code" && <CodePane key={current.key} t={current.t} slug={slug} />}
          {current?.kind === "needs" && (
            <div className="pad col">
              <div className="selectable">{current.line ? `task ${current.task}: ${current.line.trim()}` : current.text}</div>
              <div className="row">
                {current.task && (
                  <button
                    className="btn"
                    onClick={() => {
                      setView("board");
                      showTask(current.task);
                    }}
                  >
                    Open task #{current.task}
                  </button>
                )}
                {(current.source === "log" || current.source === "attention" || current.source === "paused") && (
                  <button className="btn primary" onClick={() => void approveNeeds(slug, current)}>
                    <Check size={14} /> Approve
                  </button>
                )}
                {current.source === "log" && (
                  <button className="btn" onClick={() => void resolveLine(slug, current)}>
                    Dismiss
                  </button>
                )}
                <button className={`btn ${current.source === "approval" || current.source === "plan" ? "primary" : ""}`} onClick={() => emit("terminal:focus")}>
                  Answer in Claude
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
