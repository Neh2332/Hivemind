import { FileDiff, History, Maximize2, MoreHorizontal, PanelBottom, PanelRight, Plus, SquareTerminal, X } from "lucide-react";
import { useId, useState } from "react";
import { Menu } from "@/components/Menu";
import { Meter } from "@/components/Meter";
import { Modal } from "@/components/Modal";
import { Status } from "@/components/Status";
import { emit } from "@/lib/bus";
import { useStatusline } from "@/lib/queries";
import { errorText } from "@/lib/toast";
import { useApp } from "@/store";
import { UsageBar } from "@/terminal/UsageBar";
import { Button, SegmentedControl } from "@/ui";
import { useShallow } from "zustand/react/shallow";
import { chatApi } from "./api";
import { useChanges } from "./changes";
import { useStateLook } from "./look";
import { useChat } from "./store";
import { EMPTY_STATE } from "./types";

export const TITLE_MAX = 80;
export const DEFAULT_WINDOW = 200_000;
export const CONTEXT_WARN = 0.83;

const cleanTitle = (value: string) => Array.from(value).filter((c) => c.charCodeAt(0) > 31 && !(c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159)).join("").trim();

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

interface Props {
  slug: string;
  shells: number;
  shellsShown: boolean;
}

export function ChatHeader({ slug, shells, shellsShown }: Props) {
  const state = useChat((s) => s.chats[slug]?.state) ?? EMPTY_STATE;
  const look = useStateLook(slug);
  const changesOpen = useChanges((c) => !!c.open[slug]);
  const { view, panelMode, setPanelMode } = useApp(useShallow((s) => ({ view: s.view, panelMode: s.panelMode, setPanelMode: s.setPanelMode })));
  const { data } = useStatusline(slug, state.chat_id);
  const [renaming, setRenaming] = useState(false);

  const ctx = state.context as { used?: unknown } | null;
  const used = typeof ctx?.used === "number" ? ctx.used : null;
  const size = data?.usage?.context_window?.context_window_size ?? DEFAULT_WINDOW;
  const near = used !== null && used / size >= CONTEXT_WARN;
  const kilo = (n: number) => `${Math.round(n / 1000)}k`;
  const title = state.title || "New chat";

  return (
    <div className="chat-header">
      <div className="term-bar" onDoubleClick={(e) => e.target === e.currentTarget && setPanelMode("max")}>
        <span className="chat-title selectable" title={title}>
          {title}
        </span>
        <Status status={look.status} word={look.word} symbol={look.symbol} />
        {state.queued.length > 0 && <span className="chat-queued">{state.queued.length} queued</span>}
        <div className="grow" />
        {used !== null && (
          <div className="term-meta">
            <Meter
              label="Context"
              value={used}
              max={size}
              tone={near ? "warn" : undefined}
              text={`${kilo(used)} / ${kilo(size)}${near ? " ! near the limit" : ""}`}
              valueText={`${kilo(used)} of ${kilo(size)} tokens${near ? ", near the limit" : ""}`}
            />
          </div>
        )}
        <Button size="sm" aria-label="Chats" title="Past Claude chats (Ctrl+Shift+H)" onClick={() => emit("terminal:chats")}>
          <History size={14} aria-hidden="true" />
        </Button>
        <Button size="sm" aria-label="New chat" title="New Claude chat" onClick={() => emit("terminal:restart", { fresh: true })}>
          <Plus size={14} aria-hidden="true" />
        </Button>
        <Button size="sm" aria-label="Changes" aria-pressed={changesOpen} title="Show or hide the files Claude changed" onClick={() => useChanges.getState().toggle(slug)}>
          <FileDiff size={14} aria-hidden="true" />
        </Button>
        <Button size="sm" aria-label={shells > 0 ? `Shells (${shells})` : "Shells"} aria-pressed={shellsShown} title="Show or hide shells" onClick={() => emit("terminal:drawer")}>
          <SquareTerminal size={14} aria-hidden="true" />
          {shells > 0 && <span className="term-count">{shells}</span>}
        </Button>
        <Menu
          title="More"
          trigger={<MoreHorizontal size={15} aria-hidden="true" />}
          items={[
            { label: "Rename chat", onClick: () => setRenaming(true) },
            { label: "Restart Claude", onClick: () => emit("terminal:restart", { fresh: false }) },
          ]}
        />
        {view !== "chat" && (
          <>
            <SegmentedControl
              kind="radio"
              compact
              label="Panel position"
              className="term-place"
              value={panelMode === "bottom" ? "bottom" : "right"}
              onChange={setPanelMode}
              options={[
                {
                  value: "right",
                  label: (
                    <>
                      <PanelRight size={13} aria-hidden="true" /> Right
                    </>
                  ),
                },
                {
                  value: "bottom",
                  label: (
                    <>
                      <PanelBottom size={13} aria-hidden="true" /> Bottom
                    </>
                  ),
                },
              ]}
            />
            <button className="btn ghost icon sm" onClick={() => setPanelMode("max")} title="Open in the Claude section (Ctrl+Shift+M)" aria-label="Maximize panel">
              <Maximize2 size={14} aria-hidden="true" />
            </button>
            <button className="btn ghost icon sm" onClick={() => setPanelMode("hidden")} title="Hide (Ctrl+J)" aria-label="Hide panel">
              <X size={14} aria-hidden="true" />
            </button>
          </>
        )}
      </div>
      {state.chat_id && <UsageBar slug={slug} term={state.chat_id} />}
      {renaming && <RenameDialog slug={slug} title={state.title} onClose={() => setRenaming(false)} />}
    </div>
  );
}
