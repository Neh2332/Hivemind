import { useEffect, useId, useMemo, useRef, useState } from "react";
import { errorText, toast } from "@/lib/toast";
import { Button, Card } from "@/ui";
import { chatApi } from "./api";
import { questionsOf, requestId } from "./derive";
import { useChat } from "./store";
import type { ChatItem, ChatQuestion } from "./types";

const MAX_ANSWER = 2000;

interface Pick {
  labels: string[];
  other: boolean;
  text: string;
}

const EMPTY: Pick = { labels: [], other: false, text: "" };

export function answerFor(q: ChatQuestion, p: Pick): string {
  const chosen = q.options.map((o) => o.label).filter((l) => p.labels.includes(l));
  const other = p.other ? p.text.trim() : "";
  return [...chosen, ...(other ? [other] : [])].join(", ").slice(0, MAX_ANSWER);
}

function Fieldset({ q, pick, onChange }: { q: ChatQuestion; pick: Pick; onChange: (p: Pick) => void }) {
  const group = useId();
  const type = q.multiSelect ? "checkbox" : "radio";
  const toggle = (label: string) => {
    if (!q.multiSelect) return onChange({ labels: [label], other: false, text: pick.text });
    const labels = pick.labels.includes(label) ? pick.labels.filter((l) => l !== label) : [...pick.labels, label];
    onChange({ ...pick, labels });
  };
  const toggleOther = () => onChange(q.multiSelect ? { ...pick, other: !pick.other } : { labels: [], other: true, text: pick.text });
  return (
    <fieldset className="chat-question">
      <legend className="chat-question-legend">
        {q.header && <span className="chat-question-header">{q.header}</span>} <span className="selectable">{q.question}</span>
      </legend>
      {q.options.map((o) => (
        <label key={o.label} className="chat-question-option">
          <input type={type} name={group} checked={pick.labels.includes(o.label)} onChange={() => toggle(o.label)} />
          <span>
            <span className="chat-question-label">{o.label}</span>
            {o.description && <span className="chat-question-desc">{o.description}</span>}
          </span>
        </label>
      ))}
      <label className="chat-question-option">
        <input type={type} name={group} checked={pick.other} onChange={toggleOther} />
        <span className="chat-question-label">Other</span>
      </label>
      {pick.other && <input className="input chat-question-other" aria-label={`Other answer: ${q.question}`} value={pick.text} onChange={(e) => onChange({ ...pick, text: e.target.value })} />}
    </fieldset>
  );
}

function QuestionForm({ slug, item }: { slug: string; item: ChatItem }) {
  const questions = useMemo(() => questionsOf(item.request?.questions), [item]);
  const [picks, setPicks] = useState<Pick[]>(() => questions.map(() => EMPTY));
  const [busy, setBusy] = useState(false);
  const answers = questions.map((q, i) => answerFor(q, picks[i] ?? EMPTY));
  const ready = questions.length > 0 && answers.every(Boolean);

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    try {
      await chatApi.respond(slug, { request_id: requestId(item), answers: Object.fromEntries(questions.map((q, i) => [q.question, answers[i]])) });
    } catch (e) {
      toast("error", "Couldn't send your answer", errorText(e));
      setBusy(false);
    }
  };

  return (
    <>
      {questions.map((q, i) => (
        <Fieldset key={`${i}:${q.question}`} q={q} pick={picks[i] ?? EMPTY} onChange={(p) => setPicks((all) => all.map((x, j) => (j === i ? p : x)))} />
      ))}
      <div className="chat-question-actions">
        <Button variant="primary" disabled={!ready || busy} onClick={() => void submit()}>
          Submit
        </Button>
      </div>
    </>
  );
}

interface Props {
  slug: string;
  returnFocus: () => void;
}

export function QuestionPanel({ slug, returnFocus }: Props) {
  const item = useChat((s) => {
    const c = s.chats[slug];
    if (!c) return null;
    for (const id of c.requests) if (c.items[id]?.request?.kind === "question") return c.items[id];
    return null;
  });
  const id = item?.id ?? null;
  const prev = useRef<string | null>(null);
  const box = useRef<HTMLElement>(null);
  const title = useId();

  useEffect(() => {
    if (id && prev.current !== id) box.current?.focus();
    if (!id && prev.current) {
      const active = document.activeElement;
      if (!active || active === document.body) returnFocus();
    }
    prev.current = id;
  }, [id, returnFocus]);

  if (!item) return null;
  return (
    <section className="chat-question-wrap" aria-labelledby={title} tabIndex={-1} ref={box}>
      <Card variant="attention" className="chat-question-panel">
        <div id={title} className="chat-question-title">
          Claude has a question
        </div>
        <QuestionForm key={item.id} slug={slug} item={item} />
      </Card>
    </section>
  );
}
