import { type ClipboardEvent, type DragEvent, type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, ws } from "@/lib/api";
import { on } from "@/lib/bus";
import { extOf, isTextName } from "@/lib/fileKinds";
import { errorText, toast } from "@/lib/toast";
import { captureDrop, expandDrop, isFileDrag } from "@/views/files/upload";
import { filterCommands, slashQueryOf, useSlashCommands } from "@/lib/slash";
import { useApp } from "@/store";
import { findMention, MentionPicker, optionId, useFileFind } from "./MentionPicker";
import { SlashPicker, slashOptionId } from "./SlashPicker";

export const MAX_MESSAGE = 1_000_000;
const MAX_DROP_BYTES = 200_000;
const MAX_DROP_FILES = 20;
const MAX_LINES = 12;
const MAX_ATTACH_BYTES = 20_000_000;
const ATTACH_EXT = ["png", "jpg", "jpeg", "gif", "webp", "pdf"];
const MIME_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "application/pdf": "pdf" };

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

const DRAFT_DELAY = 300;

const DISABLED_NOTE = "Claude is asking something in the terminal. Answer it there: use Open terminal above.";

interface Props {
  slug: string;
  busy: boolean;
  disabled?: boolean;
  note?: string;
  onSend: (text: string) => Promise<boolean>;
  onStop: () => void;
}

export function Composer({ slug, busy, disabled = false, note = DISABLED_NOTE, onSend, onStop }: Props) {
  const [text, setText] = useState(() => useApp.getState().drafts[slug] ?? "");
  const [error, setError] = useState("");
  const [drag, setDrag] = useState(false);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(-1);
  const [uploading, setUploading] = useState(0);
  const [menu, setMenu] = useState(false);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const sending = useRef(false);
  const nextCaret = useRef<number | null>(null);
  const browse = useRef<number | null>(null);
  const stash = useRef("");

  const mention = findMention(text, caret);
  const hasMention = mention !== null;
  const query = mention?.query ?? "";
  const open = !!mention && mention.start !== dismissed && !disabled;
  const find = useFileFind(slug, query, open);

  const slashText = slashQueryOf(text);
  const slashOpen = !open && !disabled && !slashDismissed && (slashText !== null || menu);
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
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    if (!el.scrollHeight) return;
    const style = getComputedStyle(el);
    const line = parseFloat(style.lineHeight) || 20;
    const pad = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
    el.style.height = `${Math.min(el.scrollHeight, line * MAX_LINES + pad)}px`;
  }, [text]);

  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    ref.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  }, [text]);

  useEffect(
    () =>
      on("composer:insert", ({ text: added }) => {
        browse.current = null;
        setText((prev) => `${prev}${prev && !/\s$/.test(prev) ? "\n" : ""}${added}`);
        ref.current?.focus();
      }),
    [],
  );

  useEffect(() => {
    if (browse.current !== null || text === (useApp.getState().drafts[slug] ?? "")) return;
    const timer = setTimeout(() => {
      useApp.getState().setDraft(slug, text);
    }, DRAFT_DELAY);
    return () => clearTimeout(timer);
  }, [text, slug]);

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
    const list = useApp.getState().promptHistory[slug] ?? [];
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

  const submit = async () => {
    const value = text.trim();
    if (!value || sending.current || disabled) return;
    if (value.length > MAX_MESSAGE) {
      setError("That message is over 1,000,000 characters. Shorten it and send again.");
      return;
    }
    setError("");
    sending.current = true;
    browse.current = null;
    useApp.getState().setDraft(slug, "");
    setText("");
    try {
      if (await onSend(value)) useApp.getState().pushPrompt(slug, value);
      else setText((cur) => cur || value);
    } finally {
      sending.current = false;
      ref.current?.focus();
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
    ref.current?.focus();
  };

  const pickSlash = (name: string) => {
    const at = ref.current?.selectionStart ?? text.length;
    const start = slashText !== null ? 0 : at;
    const insert = `/${name} `;
    const pos = start + insert.length;
    nextCaret.current = pos;
    setText(text.slice(0, start) + insert + text.slice(at));
    setCaret(pos);
    setMenu(false);
    ref.current?.focus();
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
    ref.current?.focus();
  };

  const addFile = () => {
    const el = ref.current;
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
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    void submit();
  };

  const upload = async (file: File, name: string) => {
    setUploading((n) => n + 1);
    try {
      const r = await api().upload<{ path: string }>(`${ws(slug)}/chat/attachments?name=${encodeURIComponent(name)}`, file);
      setText((prev) => `${prev}${prev && !/\s$/.test(prev) ? " " : ""}@${r.path} `);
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
      else if (name || file.size > MAX_DROP_BYTES) uploads.push({ file, name: name ?? file.name });
      else if (blocks.length >= MAX_DROP_FILES) refused.push(`${file.name} (more than ${MAX_DROP_FILES} files)`);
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
    ref.current?.focus();
    await Promise.all(uploads.map((u) => upload(u.file, u.name)));
    ref.current?.focus();
  };

  const onDrop = async (e: DragEvent) => {
    if (!isFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    setDrag(false);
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
    void addFiles(files);
  };

  const over = (e: DragEvent) => {
    if (!isFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    setDrag(true);
  };

  return (
    <div
      className={`composer${drag ? " drag" : ""}`}
      onDragEnter={over}
      onDragOver={over}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(false);
      }}
      onDrop={(e) => void onDrop(e)}
    >
      {drag && <div className="composer-drop">Drop files to add them to your message.</div>}
      {disabled && (
        <div className="composer-note" role="status">
          {note}
        </div>
      )}
      {error && (
        <div className="composer-error" role="alert">
          {error}
        </div>
      )}
      {open && mention && <MentionPicker query={mention.query} find={find} active={active} onActive={setActive} onPick={pick} />}
      {slashOpen && <SlashPicker list={slashList} shown={shown} active={active} onActive={setActive} onPick={pickSlash} />}
      <div className="composer-row">
        <textarea
          ref={ref}
          className="composer-input"
          rows={1}
          value={text}
          aria-label="Message Claude"
          placeholder="Message Claude (Enter to send, Shift+Enter for a new line, ! for a shell command)"
          aria-controls={open ? "mention-listbox" : slashOpen ? "slash-listbox" : undefined}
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
        <button type="button" className="btn" disabled={disabled} onClick={addFile}>
          Add file
        </button>
        <button type="button" className="btn" title="Commands (type /)" aria-expanded={slashOpen} disabled={disabled} onClick={toggleCommands}>
          Commands
        </button>
        <button type="button" className="btn" disabled={disabled || uploading > 0} onClick={() => fileInput.current?.click()}>
          {uploading > 0 ? "Uploading…" : "Attach"}
        </button>
        {busy && (
          <button type="button" className="btn" onClick={onStop}>
            Stop
          </button>
        )}
        <button type="button" className="btn primary" disabled={disabled || !text.trim()} onClick={() => void submit()}>
          Send
        </button>
      </div>
    </div>
  );
}
