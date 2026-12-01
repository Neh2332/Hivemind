import { IconCheck } from "@/components/icons";
import "./PlanStep.css";

export type PlanStepState = "done" | "active" | "waiting" | "todo";

const STATE_WORD: Record<PlanStepState, string> = {
  done: "Done",
  active: "In progress",
  waiting: "Waiting on you",
  todo: "To do",
};

interface Props {
  text: string;
  state: PlanStepState;
  owner?: string;
  note?: string;
  onToggle?: () => void;
  readOnly?: boolean;
}

export function PlanStep({ text, state, owner, note, onToggle, readOnly }: Props) {
  const body = (
    <>
      <span className={`hm-step-box is-${state}`} aria-hidden="true">
        {state === "done" && <IconCheck size={10} strokeWidth={4} />}
      </span>
      <span className={`hm-step-text is-${state}`}>
        {text}
        <span className="sr-only"> ({STATE_WORD[state]})</span>
      </span>
      {note && <span className={state === "waiting" ? "hm-step-note is-waiting" : "hm-step-note"}>{note}</span>}
      {owner && <span className="hm-step-owner">{owner}</span>}
    </>
  );
  return readOnly ? (
    <div className="hm-step">{body}</div>
  ) : (
    <button type="button" className="hm-step" aria-pressed={state === "done"} onClick={onToggle}>
      {body}
    </button>
  );
}
