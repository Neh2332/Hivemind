import { History, MoreHorizontal, PanelRight, Plus } from "lucide-react";
import { type CSSProperties, useEffect, useId, useRef, useState } from "react";
import { Menu } from "@/components/Menu";
import { Meter } from "@/components/Meter";
import { Modal } from "@/components/Modal";
import { windowPct } from "@/lib/accounts";
import { emit } from "@/lib/bus";
import { useOverlay } from "@/lib/overlays";
import { useOverview, useStatusline } from "@/lib/queries";
import { errorText } from "@/lib/toast";
import { useApp } from "@/store";
import { level, UsageDetails, UsageHint } from "@/terminal/UsageBar";
import { Button } from "@/ui";
import { useShallow } from "zustand/react/shallow";
import { chatApi } from "./api";
import { useChanges } from "./changes";
import { runningAgents, workingText } from "./derive";
import { useStateLook } from "./look";
import { ModelPicker } from "./Pickers";
import { useChat } from "./store";
import { type ChatState, EMPTY_STATE } from "./types";
import "./ChatHeader.css";

export const TITLE_MAX = 80;
export const DEFAULT_WINDOW = 200_000;
export const CONTEXT_WARN = 0.83;

const cleanTitle = (value: string) => Array.from(value).filter((c) => c.charCodeAt(0) > 31 && !(c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159)).join("").trim();

const kilo = (n: number) => `${Math.round(n / 1000)}k`;

function RenameDialog({ slug, title, onClose }: { slug: string; title: string; onClose: () => void }) {
  const [value, setValue] = useState(title);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const inputId = useId();
  const errorId = useId();

  const save = async () => {
    const next = cleanTitle(value);
    if (!next) {
      setError("Enter a name for the chat.");
      return;
    }
    if (next.length > TITLE_MAX) {
      setError(`Use ${TITLE_MAX} characters or fewer. This name has ${next.length}.`);
      return;
    }
    setSaving(true);
    try {
      await chatApi.rename(slug, next);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };

  return (
    <Modal
      title="Rename chat"
      onClose={onClose}
      width={440}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={saving} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <div className="field">
        <label htmlFor={inputId}>Chat name</label>
        <input
          id={inputId}
          className="input"
          autoFocus
          value={value}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            setValue(e.target.value);
            setError("");
          }}
          onKeyDown={(e) => e.key === "Enter" && void save()}
        />
        {error && (
          <p className="modal-error" id={errorId} role="alert">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}

function ContextRing({ slug, state }: { slug: string; state: ChatState }) {
  const { data } = useStatusline(slug, state.chat_id);
  const [open, setOpen] = useState(false);
  const popId = useId();
  const ringRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const close = () => {
    setOpen(false);
    ringRef.current?.focus();
  };
  useOverlay(open, close);
  useEffect(() => {
    if (!open) return;
    popRef.current?.focus();
    const away = (e: MouseEvent) => {
      const at = e.target as Node;
      if (!popRef.current?.contains(at) && !ringRef.current?.contains(at)) setOpen(false);
    };
    window.addEventListener("mousedown", away);
    return () => window.removeEventListener("mousedown", away);
  }, [open]);

  const ctx = state.context as { used?: unknown } | null;
  const used = typeof ctx?.used === "number" ? ctx.used : null;
  const size = data?.usage?.context_window?.context_window_size ?? DEFAULT_WINDOW;
  const near = used !== null && used / size >= CONTEXT_WARN;
  const five = data?.usage?.rate_limits?.five_hour;
  const spent = five?.used_percentage === undefined ? null : Math.min(100, Math.max(0, Math.round(windowPct(five, Date.now()))));
  const high = spent !== null && level(spent) !== "ok";

  return (
    <div className="chat-ring-wrap">
      <button
        ref={ringRef}
        type="button"
        className="chat-ring-btn"
        aria-expanded={open}
        aria-controls={popId}
        aria-haspopup="dialog"
        title="5-hour limit and usage"
        onClick={() => (open ? close() : setOpen(true))}
      >
        <span className="chat-ring" aria-hidden="true" style={{ "--pct": `${spent ?? 0}%` } as CSSProperties} />
        <span className={`chat-ring-text${high ? " is-warn" : ""}`}>
          {spent === null ? "5-hour limit after first reply" : `${spent}% of 5-hour limit used${spent >= 100 ? " · limit reached" : high ? " · almost out" : ""}`}
        </span>
      </button>
      {open && (
        <div ref={popRef} id={popId} className="chat-usage-pop" role="dialog" aria-label="Usage" tabIndex={-1}>
          {used !== null && (
            <Meter
              label="Context"
              value={used}
              max={size}
              tone={near ? "warn" : undefined}
              text={`${kilo(used)} / ${kilo(size)}${near ? " ! near the limit" : ""}`}
              valueText={`${kilo(used)} of ${kilo(size)} tokens${near ? ", near the limit" : ""}`}
            />
          )}
          {state.chat_id ? <UsageDetails slug={slug} term={state.chat_id} /> : <UsageHint />}
        </div>
      )}
    </div>
  );
}

interface Props {
  slug: string;
  shells: number;
  shellsShown: boolean;
}

export function ChatHeader({ slug, shells, shellsShown }: Props) {
  const state = useChat((s) => s.chats[slug]?.state) ?? EMPTY_STATE;
  const order = useChat((s) => s.chats[slug]?.order);
  const items = useChat((s) => s.chats[slug]?.items);
  const look = useStateLook(slug);
  const changesOpen = useChanges((c) => !!c.open[slug]);
  const { data: overview } = useOverview(slug);
  const { view, panelMode, setPanelMode, sessionPanel, toggleSessionPanel } = useApp(
    useShallow((s) => ({ view: s.view, panelMode: s.panelMode, setPanelMode: s.setPanelMode, sessionPanel: s.sessionPanel, toggleSessionPanel: s.toggleSessionPanel })),
  );
  const [renaming, setRenaming] = useState(false);

  const title = state.title || "New chat";
  const docked = view !== "chat";
  const activity = look.word === "Working" ? workingText(runningAgents(order ?? [], items ?? {}).length) : look.word;
  const place = [overview?.workspace?.name || slug, overview?.branch].filter(Boolean).join(" · ");
  const dot = look.status === "needs you" ? "waiting" : look.status;

  return (
    <div className="chat-head" onDoubleClick={(e) => docked && e.target === e.currentTarget && setPanelMode("max")}>
      <div className="chat-head-text">
        <span className="chat-title selectable" title={title}>
          {title}
        </span>
        <div className="chat-sub">
          <span className={`chat-dot is-${dot}${dot === "working" ? " hm-pulse" : ""}`} aria-hidden="true" />
          {place} · <span className="hv-status">{activity}</span>
          {state.queued.length > 0 && ` · ${state.queued.length} queued`}
        </div>
      </div>
      <div className="chat-head-actions">
        <ContextRing slug={slug} state={state} />
        <ModelPicker slug={slug} model={state.model} />
        <Button className="chat-icon-btn" aria-label="Chats" title="Past Claude chats (Ctrl+Shift+H)" onClick={() => emit("terminal:chats")}>
          <History size={16} aria-hidden="true" />
        </Button>
        <Button className="chat-icon-btn" aria-label="New chat" title="New Claude chat" onClick={() => emit("terminal:restart", { fresh: true })}>
          <Plus size={16} aria-hidden="true" />
        </Button>
        {!docked && (
          <Button className="chat-icon-btn chat-panel-toggle" aria-label="Session panel" aria-pressed={sessionPanel} title="Show or hide the session panel" onClick={toggleSessionPanel}>
            <PanelRight size={16} aria-hidden="true" />
          </Button>
        )}
        <Menu
          title="More"
          className="chat-icon-btn"
          trigger={<MoreHorizontal size={16} aria-hidden="true" />}
          items={[
            { label: "Rename chat", onClick: () => setRenaming(true) },
            { label: "Restart Claude", onClick: () => emit("terminal:restart", { fresh: false }) },
            { label: "", divider: true },
            { label: changesOpen ? "Hide changes" : "Show changes", onClick: () => useChanges.getState().toggle(slug) },
            { label: shellsShown ? "Hide shells" : shells ? `Show shells (${shells})` : "Show shells", onClick: () => emit("terminal:drawer") },
            { label: "", divider: true, hidden: !docked },
            { label: "Panel on the right", checked: panelMode !== "bottom", hidden: !docked, onClick: () => setPanelMode("right") },
            { label: "Panel at the bottom", checked: panelMode === "bottom", hidden: !docked, onClick: () => setPanelMode("bottom") },
            { label: "Maximize panel", hint: "Ctrl+Shift+M", hidden: !docked, onClick: () => setPanelMode("max") },
            { label: "Hide panel", hint: "Ctrl+J", hidden: !docked, onClick: () => setPanelMode("hidden") },
          ]}
        />
      </div>
      {renaming && <RenameDialog slug={slug} title={state.title} onClose={() => setRenaming(false)} />}
    </div>
  );
}
