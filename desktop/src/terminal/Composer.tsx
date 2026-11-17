import { type DragEvent, type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { on } from "@/lib/bus";
import { extOf, isTextName } from "@/lib/fileKinds";
import { toast } from "@/lib/toast";
import { captureDrop, expandDrop, isFileDrag } from "@/views/files/upload";

export const MAX_MESSAGE = 1_000_000;
const MAX_DROP_BYTES = 200_000;
const MAX_DROP_FILES = 20;
const MAX_LINES = 12;

export function fenced(name: string, content: string): string {
  const runs = (content.match(/`+/g) ?? []).map((m) => m.length);
  const fence = "`".repeat(Math.max(2, ...runs) + 1);
  return `${name}\n${fence}${extOf(name)}\n${content.replace(/\n$/, "")}\n${fence}\n`;
}

const DISABLED_NOTE = "Claude is asking something in the terminal. Answer it there: use Open terminal above.";

interface Props {
  busy: boolean;
  disabled?: boolean;
  note?: string;
  onSend: (text: string) => Promise<boolean>;
  onStop: () => void;
}

export function Composer({ busy, disabled = false, note = DISABLED_NOTE, onSend, onStop }: Props) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [drag, setDrag] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);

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

  useEffect(
    () =>
      on("composer:insert", ({ text: added }) => {
        setText((prev) => `${prev}${prev && !/\s$/.test(prev) ? "\n" : ""}${added}`);
        ref.current?.focus();
      }),
    [],
  );

  const submit = async () => {
    const value = text.trim();
    if (!value || sending.current || disabled) return;
    if (value.length > MAX_MESSAGE) {
      setError("That message is over 1,000,000 characters. Shorten it and send again.");
      return;
    }
    setError("");
    sending.current = true;
    setText("");
    try {
      if (!(await onSend(value))) setText((cur) => cur || value);
    } finally {
      sending.current = false;
      ref.current?.focus();
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    void submit();
  };

  const onDrop = async (e: DragEvent) => {
    if (!isFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    setDrag(false);
    const sources = captureDrop(e.dataTransfer);
    const { files, skipped } = await expandDrop(sources);
    const refused = [...skipped];
    const blocks: string[] = [];
    for (const { file } of files) {
      if (!file.type.startsWith("text/") && !isTextName(file.name)) refused.push(file.name);
      else if (file.size > MAX_DROP_BYTES) refused.push(`${file.name} (over 200 KB)`);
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
    if (refused.length) toast("info", "Only text files can be added for now.", refused.join(", "));
    ref.current?.focus();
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
      {drag && <div className="composer-drop">Drop text files to add them to your message.</div>}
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
      <div className="composer-row">
        <textarea
          ref={ref}
          className="composer-input"
          rows={1}
          value={text}
          aria-label="Message Claude"
          placeholder="Message Claude (Enter to send, Shift+Enter for a new line)"
          onChange={(e) => {
            setText(e.target.value);
            if (error) setError("");
          }}
          onKeyDown={onKeyDown}
        />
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
