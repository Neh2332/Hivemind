import { type FormEvent, type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { sendPrompt } from "@/lib/workflows";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { useAnswering } from "@/terminal/answering";
import { IconSend } from "../icons";

const MAX_ROWS = 4;
export const ANSWERING_NOTE = "Claude is answering. Open Hive chat to follow.";

export function useMiniVisible(): boolean {
  return useApp((s) => !!s.slug && s.view !== "chat" && s.panelMode === "hidden");
}

export function MiniComposer() {
  const { slug, setView } = useApp(useShallow((s) => ({ slug: s.slug, setView: s.setView })));
  const visible = useMiniVisible();
  const locked = useAnswering(slug);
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
    if (!body || locked) return;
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
        value={locked ? "" : text}
        disabled={locked}
        aria-label="Message to Claude"
        placeholder={locked ? ANSWERING_NOTE : "Ask the hive to plan, build or review something…"}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
      />
      {locked ? (
        <button type="button" className="btn sm" onClick={() => setView("chat")}>
          Open Hive chat
        </button>
      ) : (
        <button type="submit" className="hv-send" aria-label="Send to Claude" title="Send to Claude (Enter)" disabled={!text.trim()}>
          <IconSend size={17} />
        </button>
      )}
    </form>
  );
}
