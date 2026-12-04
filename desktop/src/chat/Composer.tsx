import { ArrowUp, AtSign, Plus, Slash, Square, X } from "lucide-react";
import { type ClipboardEvent, type DragEvent, type KeyboardEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Menu } from "@/components/Menu";
import { emit } from "@/lib/bus";
import { confirm } from "@/lib/dialogs";
import { extOf, isTextName } from "@/lib/fileKinds";
import { errorText, toast } from "@/lib/toast";
import { Button } from "@/ui";
import { captureDrop, expandDrop, isFileDrag } from "@/views/files/upload";
import { chatApi, type PermissionMode, type SendMode } from "./api";
import { useDrafts } from "./drafts";
import { findMention, MENTION_LISTBOX, MentionPicker, optionId, useFileFind } from "./MentionPicker";
import { agentName } from "./derive";
import { chooseMode, MODES, ModePicker } from "./Pickers";
import { usePicked, useRoot } from "./pick";
import { useChat } from "./store";
import { filterCommands, type SlashAction, slashAction, slashQueryOf, terminalNeeded, useSlashCommands } from "./slash";
import { SLASH_LISTBOX, SlashPicker, slashOptionId } from "./SlashPicker";
import { AttachmentThumb, attachmentLabel, isImageName } from "./Thumb";
import type { ChatState } from "./types";
import "./Composer.css";

export const MAX_MESSAGE = 200_000;
export const MAX_ATTACHMENTS = 10;
const MAX_DROP_BYTES = 200_000;
const MAX_DROP_FILES = 20;
const MAX_LINES = 8;
const MAX_ATTACH_BYTES = 20_000_000;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TOO_BIG = "Images can be at most 5 MB.";
const MAX_HISTORY = 50;
const ATTACH_EXT = ["png", "jpg", "jpeg", "gif", "webp", "pdf"];
const MIME_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "application/pdf": "pdf" };

export const STEER_LABEL = "Steer (restarts Claude)";

type BusyMode = Exclude<SendMode, "start">;

const NO_NAMES: string[] = [];
const SUB_NOTE = "composer-sub-note";

const history = new Map<string, string[]>();
const remembered = new Map<string, BusyMode>();

export function fenced(name: string, content: string): string {
  const runs = (content.match(/`+/g) ?? []).map((m) => m.length);
  const fence = "`".repeat(Math.max(2, ...runs) + 1);
  return `${name}\n${fence}${extOf(name)}\n${content.replace(/\n$/, "")}\n${fence}\n`;
}

function attachName(file: File): string | null {
  if (ATTACH_EXT.includes(extOf(file.name))) return file.name;
  const byType = MIME_EXT[file.type];
  return byType ? `${file.name || "pasted"}.${byType}` : null;
}

interface Props {
  slug: string;
  state: ChatState;
  busy: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onStop: () => void;
  onSendError: (message: string | null) => void;
}

export function Composer({ slug, state, busy, inputRef, onStop, onSendError }: Props) {
  const text = useDrafts((s) => s.drafts[slug]?.text) ?? "";
  const attachments = useDrafts((s) => s.drafts[slug]?.attachments) ?? NO_NAMES;
  const [error, setError] = useState("");
  const [drag, setDrag] = useState(false);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(-1);
  const [uploading, setUploading] = useState(0);
  const [menu, setMenu] = useState(false);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [defaultMode, setDefaultMode] = useState<BusyMode>(() => remembered.get(slug) ?? "queue");
  const root = useRef<HTMLDivElement>(null);
  const viewing = useRoot(slug);
  const viewedItem = useChat((s) => (viewing ? s.chats[slug]?.items[viewing] : undefined));
  const fileInput = useRef<HTMLInputElement>(null);
  const sending = useRef(false);
  const nextCaret = useRef<number | null>(null);
  const browse = useRef<number | null>(null);
  const stash = useRef("");

  const setText = (value: string | ((cur: string) => string)) =>
    useDrafts.getState().update(slug, (d) => ({ text: typeof value === "function" ? value(d.text) : value }));

  const mention = findMention(text, caret);
  const hasMention = mention !== null;
  const query = mention?.query ?? "";
  const open = !viewing && !!mention && mention.start !== dismissed;
  const find = useFileFind(slug, query, open);

  const slashText = slashQueryOf(text);
  const slashOpen = !viewing && !open && !slashDismissed && (slashText !== null || menu);
  const slashList = useSlashCommands(slug, slashOpen);
  const shown = filterCommands(slashList.commands, slashText ?? "");

  useEffect(() => {
    if (!hasMention) setDismissed(-1);
  }, [hasMention]);

  useEffect(() => {
    if (slashText === null) setSlashDismissed(false);
  }, [slashText]);

  useEffect(() => {
    setActive(0);
  }, [query, slashText]);

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    if (!el.scrollHeight) return;
    const style = getComputedStyle(el);
    const line = parseFloat(style.lineHeight) || 20;
    const pad = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
    el.style.height = `${Math.min(el.scrollHeight, line * MAX_LINES + pad)}px`;
  }, [text, inputRef]);

  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    inputRef.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  }, [text, inputRef]);

  const focus = () => inputRef.current?.focus();

  const recall = (value: string) => {
    nextCaret.current = value.length;
    setText(value);
    setCaret(value.length);
  };

  const browseHistory = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const up = e.key === "ArrowUp";
    if ((!up && e.key !== "ArrowDown") || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return false;
    const el = e.currentTarget;
    if (el.selectionStart !== el.selectionEnd) return false;
    const list = history.get(slug) ?? [];
    const at = browse.current;
    if (up) {
      if (el.value.slice(0, el.selectionStart).includes("\n") || !list.length || at === 0) return false;
      if (at === null) stash.current = el.value;
      browse.current = at === null ? list.length - 1 : Math.min(at - 1, list.length - 1);
      recall(list[browse.current]);
      return true;
    }
    if (at === null || el.value.slice(el.selectionEnd).includes("\n")) return false;
    if (at + 1 < list.length) {
      browse.current = at + 1;
      recall(list[browse.current]);
    } else {
      browse.current = null;
      recall(stash.current);
    }
    return true;
  };

  const openPicker = (which: "model" | "mode") =>
    (which === "model" ? document : root.current)?.querySelector<HTMLButtonElement>(which === "model" ? '#claude-terminal [data-picker="model"] button' : '[data-picker="mode"] button')?.click();

  const runSlash = async (action: SlashAction, name: string) => {
    setText("");
    setMenu(false);
    if (action.kind === "model") openPicker("model");
    else if (action.kind === "mode") {
      if (action.mode) await chooseMode(slug, action.mode as PermissionMode, state.mode, state.connected);
      else openPicker("mode");
    } else if (action.kind === "new") {
      if (busy && !(await confirm({ title: "Start a new Claude chat?", body: "The running turn stops and a fresh conversation starts. The old one stays on disk.", confirmLabel: "New chat" }))) {
        focus();
        return;
      }
      try {
        await chatApi.newChat(slug);
      } catch (e) {
        toast("error", "Couldn't start a new chat", errorText(e));
      }
      focus();
    } else if (action.kind === "terminal") {
      toast("info", terminalNeeded(name), undefined, 0, { label: "Open shell", run: () => emit("terminal:new-shell") });
      focus();
    }
  };

  const submit = async (override?: BusyMode) => {
    const value = text.trim();
    if (viewing || !value || sending.current) return;
    if (value.length > MAX_MESSAGE) {
      setError("That message is over 200,000 characters. Shorten it and send again.");
      return;
    }
    const slash = /^\/(\S+)$/.exec(value);
    if (slash) {
      const action = slashAction(slash[1], slashList.commands);
      if (action.kind !== "prompt") {
        await runSlash(action, slash[1]);
        return;
      }
    }
    setError("");
    onSendError(null);
    sending.current = true;
    browse.current = null;
    const mode: SendMode = busy ? (override ?? defaultMode) : "queue";
    if (busy && override) {
      remembered.set(slug, override);
      setDefaultMode(override);
    }
    const sent = attachments;
    useDrafts.getState().clear(slug);
    try {
      await chatApi.send(slug, { text: value, mode, ...(sent.length ? { attachments: sent } : {}) });
      const list = history.get(slug) ?? [];
      if (list[list.length - 1] !== value) history.set(slug, [...list, value].slice(-MAX_HISTORY));
    } catch (e) {
      setText((cur) => cur || value);
      useDrafts.getState().update(slug, (d) => (d.attachments.length ? {} : { attachments: sent }));
      onSendError(errorText(e));
    } finally {
      sending.current = false;
      focus();
    }
  };

  const pick = (path: string) => {
    if (!mention) return;
    const before = text.slice(0, mention.start);
    const insert = `@${path} `;
    const pos = before.length + insert.length;
    nextCaret.current = pos;
    setText(before + insert + text.slice(caret));
    setCaret(pos);
    focus();
  };

  const pickSlash = (name: string) => {
    const action = slashAction(name, slashList.commands);
    if (action.kind !== "prompt") {
      void runSlash(action, name);
      return;
    }
    const at = inputRef.current?.selectionStart ?? text.length;
    const start = slashText !== null ? 0 : at;
    const insert = `/${name} `;
    const pos = start + insert.length;
    nextCaret.current = pos;
    setText(text.slice(0, start) + insert + text.slice(at));
    setCaret(pos);
    setMenu(false);
    focus();
  };

  const closeSlash = () => {
    setMenu(false);
    if (slashText !== null) setSlashDismissed(true);
  };

  const toggleCommands = () => {
    if (slashOpen) closeSlash();
    else {
      setSlashDismissed(false);
      setActive(0);
      setMenu(true);
    }
    focus();
  };

  const addFile = () => {
    const el = inputRef.current;
    const at = el?.selectionStart ?? text.length;
    const before = text.slice(0, at);
    const lead = before && !/\s$/.test(before) ? " " : "";
    const pos = before.length + lead.length + 1;
    nextCaret.current = pos;
    setDismissed(-1);
    setText(`${before}${lead}@${text.slice(at)}`);
    setCaret(pos);
    el?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (viewing) {
      if (e.key === "Escape" && busy) {
        e.preventDefault();
        onStop();
      }
      return;
    }
    if (open && mention) {
      const n = find.paths.length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (n) setActive((a) => (a + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
        return;
      }
      if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
        e.preventDefault();
        if (find.paths[active]) pick(find.paths[active]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDismissed(mention.start);
        return;
      }
    }
    if (slashOpen) {
      const n = shown.length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (n) setActive((a) => (a + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
        return;
      }
      if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
        const exact = shown[active]?.name === slashText;
        if (e.key === "Tab" || (n && !exact)) {
          e.preventDefault();
          if (shown[active]) pickSlash(shown[active].name);
          return;
        }
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeSlash();
        return;
      }
    }
    if (browseHistory(e)) {
      e.preventDefault();
      return;
    }
    if (e.key === "Escape" && browse.current !== null) {
      e.preventDefault();
      e.stopPropagation();
      browse.current = null;
      recall(stash.current);
      return;
    }
    if (e.key === "Escape" && busy) {
      e.preventDefault();
      onStop();
      return;
    }
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    void submit();
  };

  const upload = async (file: File, name: string) => {
    setUploading((n) => n + 1);
    try {
      const r = await chatApi.attach(slug, name, file);
      useDrafts.getState().update(slug, (d) => ({ attachments: [...d.attachments, r.name] }));
    } catch (e) {
      toast("error", `Couldn't attach ${file.name || name}`, errorText(e));
    } finally {
      setUploading((n) => n - 1);
    }
  };

  const addFiles = async (files: File[], skipped: string[] = []) => {
    const refused = [...skipped];
    const blocks: string[] = [];
    const uploads: { file: File; name: string }[] = [];
    for (const file of files) {
      const name = attachName(file);
      const isText = file.type.startsWith("text/") || isTextName(file.name);
      if (!name && !isText) refused.push(file.name);
      else if (file.size > MAX_ATTACH_BYTES) refused.push(`${file.name} (over 20 MB)`);
      else if (name && isImageName(name) && file.size > MAX_IMAGE_BYTES) toast("error", `Couldn't attach ${file.name || name}`, IMAGE_TOO_BIG);
      else if (name || file.size > MAX_DROP_BYTES) {
        if (attachments.length + uploading + uploads.length >= MAX_ATTACHMENTS) refused.push(`${file.name} (more than ${MAX_ATTACHMENTS} attachments)`);
        else uploads.push({ file, name: name ?? file.name });
      } else if (blocks.length >= MAX_DROP_FILES) refused.push(`${file.name} (more than ${MAX_DROP_FILES} files)`);
      else {
        try {
          blocks.push(fenced(file.name, await file.text()));
        } catch {
          refused.push(`${file.name} (could not be read)`);
        }
      }
    }
    if (blocks.length) setText((prev) => `${prev}${prev && !prev.endsWith("\n") ? "\n" : ""}${blocks.join("\n")}`);
    if (refused.length) toast("info", "Only images, PDFs and text files can be added.", refused.join(", "));
    focus();
    await Promise.all(uploads.map((u) => upload(u.file, u.name)));
    focus();
  };

  const onDrop = async (e: DragEvent) => {
    if (!isFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    setDrag(false);
    if (viewing) return;
    const { files, skipped } = await expandDrop(captureDrop(e.dataTransfer));
    await addFiles(
      files.map((f) => f.file),
      skipped,
    );
  };

  const onPaste = (e: ClipboardEvent) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (!files.length) return;
    e.preventDefault();
    if (!viewing) void addFiles(files);
  };

  const over = (e: DragEvent) => {
    if (viewing || !isFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    setDrag(true);
  };

  const canSend = !viewing && !!text.trim();

  return (
    <div
      ref={root}
      className={`composer${drag ? " drag" : ""}`}
      onDragEnter={over}
      onDragOver={over}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(false);
      }}
      onDrop={(e) => void onDrop(e)}
    >
      <div className="composer-col">
        {viewing && viewedItem && (
          <div id={SUB_NOTE} className="composer-sub" role="note">
            <span>Viewing {agentName(viewedItem)}&apos;s thread. Go back to the Manager to send a message.</span>
            <Button
              size="sm"
              onClick={() => {
                usePicked.getState().pick(slug, null);
                focus();
              }}
            >
              Back to Manager
            </Button>
          </div>
        )}
        {drag && <div className="composer-drop">Drop files to add them to your message.</div>}
        {error && (
          <div className="composer-error" role="alert">
            {error}
          </div>
        )}
        <div className="composer-box">
          {open && mention && <MentionPicker query={mention.query} find={find} active={active} onActive={setActive} onPick={pick} />}
          {slashOpen && <SlashPicker list={slashList} shown={shown} active={active} onActive={setActive} onPick={pickSlash} />}
          {attachments.length > 0 && (
            <ul className="composer-chips" aria-label="Attachments">
              {attachments.map((name) => {
                const label = attachmentLabel(name);
                return (
                  <li key={name} className="composer-chip">
                    {isImageName(name) && <AttachmentThumb slug={slug} name={name} />}
                    <span className="composer-chip-name selectable">{label}</span>
                    <Button
                      size="sm"
                      aria-label={`Remove ${label}`}
                      title={`Remove ${label}`}
                      onClick={() => useDrafts.getState().update(slug, (d) => ({ attachments: d.attachments.filter((n) => n !== name) }))}
                    >
                      <X size={14} aria-hidden="true" />
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          <textarea
            ref={inputRef}
            className="composer-input"
            rows={2}
            value={text}
            readOnly={!!viewing}
            aria-label="Message to Claude"
            aria-describedby={viewing ? SUB_NOTE : undefined}
            placeholder="Ask Manager anything, or @mention a file…"
            aria-controls={open && find.paths.length ? MENTION_LISTBOX : slashOpen && shown.length ? SLASH_LISTBOX : undefined}
            aria-activedescendant={open && find.paths.length ? optionId(active) : slashOpen && shown.length ? slashOptionId(active) : undefined}
            aria-autocomplete="list"
            onChange={(e) => {
              browse.current = null;
              setMenu(false);
              setText(e.target.value);
              setCaret(e.target.selectionStart);
              if (error) setError("");
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
          />
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            tabIndex={-1}
            data-testid="composer-file-input"
            onChange={(e) => {
              const picked = Array.from(e.target.files ?? []);
              e.target.value = "";
              if (picked.length) void addFiles(picked);
            }}
          />
          <div className="composer-footer">
            <div className="composer-tools">
              <Button className="chat-icon-btn" aria-label={uploading > 0 ? "Uploading…" : "Attach"} title="Attach files" disabled={!!viewing || uploading > 0} onClick={() => fileInput.current?.click()}>
                <Plus size={18} aria-hidden="true" />
              </Button>
              <Button className="chat-icon-btn" aria-label="Add file" title="Mention a file (@)" disabled={!!viewing} onClick={addFile}>
                <AtSign size={18} aria-hidden="true" />
              </Button>
              <Button className="chat-icon-btn" aria-label="Commands" title="Commands (type /)" disabled={!!viewing} aria-expanded={slashOpen} onClick={toggleCommands}>
                <Slash size={18} aria-hidden="true" />
              </Button>
              <ModePicker slug={slug} mode={state.mode} connected={state.connected} />
              <span className="composer-mode-hint">{MODES.find((m) => m.id === state.mode)?.hint}</span>
            </div>
            <div className="composer-actions">
              {busy && (
                <Button className="chat-send is-stop" aria-label="Stop" title="Stop Claude (Esc)" onClick={onStop}>
                  <Square size={14} aria-hidden="true" />
                </Button>
              )}
              {busy && canSend ? (
                <Menu
                  side="up"
                  align="right"
                  className="btn primary chat-send"
                  title="Send while Claude works"
                  trigger={
                    <>
                      <ArrowUp size={18} aria-hidden="true" />
                      <span className="sr-only">Send</span>
                    </>
                  }
                  items={[
                    { label: STEER_LABEL, checked: defaultMode === "steer", onClick: () => void submit("steer") },
                    { label: "Queue", hint: "Sent after Claude finishes", checked: defaultMode === "queue", onClick: () => void submit("queue") },
                  ]}
                />
              ) : (
                !busy && (
                  <Button variant="primary" className="chat-send" aria-label="Send" title="Send (Enter)" disabled={!canSend} onClick={() => void submit()}>
                    <ArrowUp size={18} aria-hidden="true" />
                  </Button>
                )
              )}
            </div>
          </div>
        </div>
        <div className="composer-hints">
          <span>Enter to send · Shift + Enter for a new line</span>
          {state.mode === "acceptEdits" && <span className="composer-accept">⏵⏵ accept edits on</span>}
        </div>
      </div>
    </div>
  );
}
