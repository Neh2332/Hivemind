import { ShieldQuestion } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ws } from "@/lib/api";
import { useChatClaims } from "@/lib/chat";
import { playApproval, unlockAudio } from "@/lib/chime";
import { notify } from "@/lib/notify";
import { queryClient, useApprovals } from "@/lib/queries";
import { errorText, toast } from "@/lib/toast";
import type { Approval } from "@/lib/types";
import { useApp } from "@/store";
import { Modal } from "./Modal";

export const isQuestion = (a: Approval) => a.kind === "question";
export const isPlan = (a: Approval) => a.kind === "plan";
export const isInteractive = (a: Approval) => isQuestion(a) || isPlan(a);

export async function decide(slug: string, a: Approval, decision: "approve" | "reject" | "pass", always = false): Promise<boolean> {
  try {
    const body = { decision, always, ...(decision === "approve" && isPlan(a) ? { mode: "default" } : {}) };
    const res = await api().post<{ message: string }>(`${ws(slug)}/approvals/${a.id}`, body);
    queryClient.setQueryData<Approval[]>(["approvals", slug], (old) => (old ?? []).filter((x) => x.id !== a.id));
    toast(decision === "approve" ? "success" : "info", res.message, undefined, 2500);
    return true;
  } catch (e) {
    toast("error", "Couldn't answer the approval", errorText(e));
    return false;
  }
}

const RISK: Record<string, { label: string; tone: string }> = {
  low: { label: "Low risk", tone: "success" },
  medium: { label: "Be careful", tone: "warning" },
  high: { label: "High risk", tone: "danger" },
};

export const isCommand = (a: Approval) => a.tool === "Bash" || a.tool === "PowerShell";
export const alwaysLabel = (a: Approval) => (isCommand(a) ? "Always approve this command" : "Always approve this action");

export function ApprovalDetails({ a }: { a: Approval }) {
  const verb = isCommand(a) ? "run" : "use";
  const risk = isInteractive(a) ? undefined : RISK[a.risk ?? ""];
  return (
    <>
      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
        <span className="badge accent">{a.agent ?? "manager"}</span>
        <span className="muted">wants to {verb}</span>
        <span className="badge">{a.tool}</span>
        {a.task ? <span className="badge info">task #{a.task}</span> : null}
      </div>
      {a.summary && (
        <div className="row approval-summary" style={{ alignItems: "flex-start", gap: 8 }}>
          <span className={`badge ${risk?.tone ?? ""}`} style={{ flex: "none" }}>
            {risk?.label ?? "Check this"}
          </span>
          <span className="selectable">{a.summary}</span>
        </div>
      )}
      {isQuestion(a) ? (
        <div className="col approval-questions" style={{ gap: 8 }}>
          {(a.questions ?? []).map((q) => (
            <div key={q.question} className="selectable">
              {q.header ? <span className="badge" style={{ marginRight: 8 }}>{q.header}</span> : null}
              {q.question}
            </div>
          ))}
        </div>
      ) : (
        <pre
          className={`selectable mono${isPlan(a) ? " approval-plan" : ""}`}
          style={{ margin: 0, padding: 12, background: "var(--bg-sunken)", border: "1px solid var(--border)", borderRadius: 6, whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: 260, overflow: "auto", fontSize: 12 }}
        >
          {(isPlan(a) ? a.plan : a.detail) || "(no details)"}
        </pre>
      )}
      {isPlan(a) && a.planTruncated ? <div className="muted approval-plan-note">The plan was too long to show in full. Only the start is shown.</div> : null}
      {a.reason && (
        <div className="row" style={{ alignItems: "flex-start", color: "var(--text-2)" }}>
          <ShieldQuestion size={16} style={{ flex: "none", marginTop: 2, color: "var(--warning)" }} />
          <span className="selectable">{a.reason}</span>
        </div>
      )}
    </>
  );
}

export function ApprovalWatcher() {
  const slug = useApp((s) => s.slug);
  const { data } = useApprovals(slug);
  const [later, setLater] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const notified = useRef(new Set<string>());
  const shown = useRef<string | null>(null);
  const openedAt = useRef(0);

  const claimed = useChatClaims((s) => s.ids);
  const open = (data ?? []).filter((a) => !(a.id in claimed));
  const current = open.find((a) => !later.has(a.id)) ?? null;
  const currentId = current?.id;

  useEffect(() => {
    openedAt.current = Date.now();
  }, [currentId]);

  const deferCurrent = useCallback(() => {
    if (currentId) setLater((old) => new Set([...old, currentId]));
  }, [currentId]);

  useEffect(() => {
    for (const a of data ?? []) {
      if (notified.current.has(a.id)) continue;
      notified.current.add(a.id);
      if (useApp.getState().approvalChime) playApproval();
      void notify("Hivemind needs your approval", `${a.agent ?? "manager"} wants to use ${a.tool}: ${(a.detail ?? "").slice(0, 120)}`);
    }
  }, [data]);

  useEffect(() => {
    const unlock = () => unlockAudio();
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  useEffect(() => {
    if (shown.current && !(data ?? []).some((a) => a.id === shown.current)) {
      toast("warning", "An approval closed", "It was answered elsewhere or timed out and went back to Claude's own prompt.", 4000);
    }
    shown.current = current?.id ?? null;
  }, [data, current]);

  useEffect(() => {
    if (!current || !slug) return;
    const onKey = (e: KeyboardEvent) => {
      if (busy || e.ctrlKey || e.metaKey || e.altKey || Date.now() - openedAt.current < 1000) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "y" || e.key === "n") {
        e.preventDefault();
        e.stopPropagation();
        void answer(e.key === "n" ? "reject" : isQuestion(current!) ? "pass" : "approve");
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  if (!current || !slug) return null;

  async function answer(decision: "approve" | "reject" | "pass", always = false) {
    if (!current || !slug) return;
    setBusy(true);
    shown.current = null;
    await decide(slug, current, decision, always);
    setBusy(false);
  }

  const remaining = open.length - 1;
  const interactive = isInteractive(current);
  return (
    <Modal
      key={current.id}
      title={`${interactive ? "Approve this action?" : "Allow?"}${remaining > 0 ? `  (${remaining} more waiting)` : ""}`}
      tone="warning"
      width={640}
      onClose={deferCurrent}
      footer={
        <>
          <button className="btn ghost" onClick={deferCurrent} title="Decide later in Review" data-autofocus>
            Later
          </button>
          <div className="grow" />
          <button className="btn danger" disabled={busy} onClick={() => void answer("reject")}>
            {interactive ? "Deny" : "No, find another way"} <kbd>N</kbd>
          </button>
          {!interactive && (
            <button className="btn" disabled={busy} onClick={() => void answer("approve", true)} title="Approve now and every time this exact action comes up again">
              Yes, don't ask again
            </button>
          )}
          {isQuestion(current) ? (
            <button className="btn primary" disabled={busy} onClick={() => void answer("pass")} title="Leave it for Claude's own dialog in the terminal">
              Answer in terminal <kbd>Y</kbd>
            </button>
          ) : (
            <button className="btn primary" disabled={busy} onClick={() => void answer("approve")}>
              {interactive ? "Approve" : "Yes"} <kbd>Y</kbd>
            </button>
          )}
        </>
      }
    >
      <ApprovalDetails a={current} />
    </Modal>
  );
}
