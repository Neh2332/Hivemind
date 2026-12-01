import { Fragment, type ReactNode } from "react";
import { lineNo, type DiffLine } from "@/components/DiffView";
import { Button } from "./Button";
import "./DiffHunk.css";

export type HunkDecision = "accepted" | "rejected";

interface Props {
  range: string;
  lines: DiffLine[];
  decision?: HunkDecision | null;
  onAccept?: () => void;
  onReject?: () => void;
  onUndo?: () => void;
  onComment?: (line: DiffLine) => void;
  below?: (line: DiffLine) => ReactNode;
}

const SIGN = { add: ["+", " added"], del: ["-", " removed"] } as const;

export function DiffHunk({ range, lines, decision, onAccept, onReject, onUndo, onComment, below }: Props) {
  const decidable = !!onAccept || !!onReject;
  return (
    <section className="hm-hunk" aria-label={`Changes ${range}`}>
      <header className="hm-hunk-head">
        <span className="hm-hunk-range">{range}</span>
        {decision ? (
          <>
            <span className={decision === "accepted" ? "hm-hunk-decision is-accepted" : "hm-hunk-decision"}>{decision === "accepted" ? "Accepted" : "Rejected"}</span>
            <Button size="sm" onClick={onUndo} aria-label={`Undo ${decision === "accepted" ? "accept" : "reject"} ${range}`}>
              Undo
            </Button>
          </>
        ) : (
          decidable && (
            <>
              <Button size="sm" onClick={onReject} aria-label={`Reject ${range}`}>
                Reject
              </Button>
              <Button size="sm" variant="primary" onClick={onAccept} aria-label={`Accept ${range}`}>
                Accept
              </Button>
            </>
          )
        )}
      </header>
      <div className={decision ? "hm-hunk-lines is-decided" : "hm-hunk-lines"}>
        {lines
          .filter((l) => l.kind === "add" || l.kind === "del" || l.kind === "ctx")
          .map((l, i) => {
            const sign = l.kind === "add" || l.kind === "del" ? SIGN[l.kind] : null;
            const n = lineNo(l);
            const can = !!onComment && n !== undefined;
            const extra = below && n !== undefined ? below(l) : null;
            return (
              <Fragment key={i}>
                <div className={`hm-hunk-line is-${l.kind}${can ? " commentable" : ""}`}>
                  {can && (
                    <button type="button" className="diff-add-comment" aria-label={`Comment on ${l.kind === "del" ? "removed " : ""}line ${n}`} onClick={() => onComment(l)}>
                      +
                    </button>
                  )}
                  <span className="hm-hunk-no">{n ?? ""}</span>
                  <span className="hm-hunk-sign">
                    {sign?.[0]}
                    {sign && <span className="sr-only">{sign[1]}</span>}
                  </span>
                  <span className="hm-hunk-text">{l.text || " "}</span>
                </div>
                {extra ? <div className="hm-hunk-below">{extra}</div> : null}
              </Fragment>
            );
          })}
      </div>
    </section>
  );
}
