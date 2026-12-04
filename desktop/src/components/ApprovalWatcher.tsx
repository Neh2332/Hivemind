import { ShieldQuestion } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { claimKey, useChatClaims } from "@/chat/claims";
import { api, ws } from "@/lib/api";
import { playApproval, unlockAudio } from "@/lib/chime";
import { notify } from "@/lib/notify";
import { queryClient, useApprovals } from "@/lib/queries";
import { errorText, toast } from "@/lib/toast";
import type { Approval } from "@/lib/types";
import { useApp } from "@/store";
import { Modal } from "./Modal";

export async function decide(slug: string, a: Approval, decision: "approve" | "reject", always = false): Promise<boolean> {
  try {
    const body = { decision, always };
    const res = await api().post<{ message: string }>(`${ws(slug)}/approvals/${a.id}`, body);
    await queryClient.cancelQueries({ queryKey: ["approvals", slug] });
    queryClient.setQueryData<Approval[]>(["approvals", slug], (old) => (old ?? []).filter((x) => x.id !== a.id));
    toast(decision === "approve" ? "success" : "info", res.message, undefined, 2500);
    return true;
  } catch (e) {
    toast("error", "Couldn't answer the approval", errorText(e));
    return false;
  }
}

export const RISK: Record<string, { label: string; tone: string }> = {
  low: { label: "Low risk", tone: "success" },
  medium: { label: "Be careful", tone: "warning" },
  high: { label: "High risk", tone: "danger" },
};

export const isCommand = (a: Approval) => a.tool === "Bash" || a.tool === "PowerShell";
export const approvalAsk = (a: Approval) => `${a.agent ?? "manager"} would like to ${isCommand(a) ? "run a command" : `use ${a.tool}`}`;
export const alwaysLabel = (a: Approval) => (isCommand(a) ? "Always approve this command" : "Always approve this action");

export function ApprovalDetails({ a }: { a: Approval }) {
  const verb = isCommand(a) ? "run" : "use";
  const risk = RISK[a.risk ?? ""];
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
      <pre
        className="selectable mono"
        style={{ margin: 0, padding: 12, background: "var(--bg-200)", border: "1px solid var(--line)", borderRadius: "var(--radius-xs)", whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: 260, overflow: "auto", fontSize: 12 }}
      >
        {a.detail || "(no details)"}
      </pre>
      {a.reason && (
        <div className="row" style={{ alignItems: "flex-start", color: "var(--ink-soft)" }}>
          <ShieldQuestion size={16} style={{ flex: "none", marginTop: 2, color: "var(--accent)" }} />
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
  const open = useMemo(() => (data ?? []).filter((a) => !(slug && claimKey(slug, a.id) in claimed)), [data, claimed, slug]);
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
        void answer(e.key === "n" ? "reject" : "approve");
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  if (!current || !slug) return null;

  async function answer(decision: "approve" | "reject", always = false) {
    if (!current || !slug) return;
    setBusy(true);
    shown.current = null;
    await decide(slug, current, decision, always);
    setBusy(false);
  }

  const remaining = open.length - 1;
  return (
    <Modal
      key={current.id}
      title={`Allow?${remaining > 0 ? `  (${remaining} more waiting)` : ""}`}
      tone="warning"
      role="alertdialog"
      width={640}
      onClose={deferCurrent}
      footer={
        <>
          <button className="btn ghost" onClick={deferCurrent} title="Decide later in Review" data-autofocus>
            Later
          </button>
          <div className="grow" />
          <button className="btn danger" disabled={busy} onClick={() => void answer("reject")}>
            No, find another way <kbd>N</kbd>
          </button>
          <button className="btn" disabled={busy} onClick={() => void answer("approve", true)} title="Approve now and every time this exact action comes up again">
            Yes, don't ask again
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void answer("approve")}>
            Yes <kbd>Y</kbd>
          </button>
        </>
      }
    >
      <ApprovalDetails a={current} />
    </Modal>
  );
}
