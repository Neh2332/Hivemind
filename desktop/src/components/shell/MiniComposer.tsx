import { type FormEvent, type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { sendPrompt } from "@/lib/workflows";
import { useApp } from "@/store";
import { IconSend } from "../icons";

const MAX_ROWS = 4;

export function useMiniVisible(): boolean {
  return useApp((s) => !!s.slug && s.view !== "chat" && s.panelMode === "hidden");
}

export function MiniComposer() {
  const visible = useMiniVisible();
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    if (!el.scrollHeight) return;
    const line = parseFloat(getComputedStyle(el).lineHeight) || 20;
    el.style.height = `${Math.min(el.scrollHeight, line * MAX_ROWS)}px`;
  }, [text, visible]);

  if (!visible) return null;

  const send = () => {
    const body = text.trim();
    if (!body) return;
    sendPrompt(body);
    setText("");
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    send();
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    send();
  };

  return (
    <form className="hv-glass hv-mini mini-composer" onSubmit={onSubmit} aria-label="Ask the hive">
      <img src="/logo.png" alt="" draggable={false} />
      <textarea
        ref={ref}
        rows={1}
        value={text}
        aria-label="Message to Claude"
        placeholder="Ask the hive to plan, build or review something…"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <button type="submit" className="hv-send" aria-label="Send to Claude" title="Send to Claude (Enter)" disabled={!text.trim()}>
        <IconSend size={17} />
      </button>
    </form>
  );
}
