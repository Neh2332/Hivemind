import { Fragment, type ReactNode, useMemo } from "react";
import "./DiffView.css";

export type DiffLine = { kind: "add" | "del" | "hunk" | "meta" | "ctx"; text: string; a?: number; b?: number };

export function parseDiff(diff: string): DiffLine[] {
  const out: DiffLine[] = [];
  let a = 0;
  let b = 0;
  let endA = 0;
  let endB = 0;
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("@@")) {
      const m = /@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))?/.exec(raw);
      a = m ? Number(m[1]) : 0;
      b = m ? Number(m[3]) : 0;
      endA = m ? a + Number(m[2] ?? 1) : 0;
      endB = m ? b + Number(m[4] ?? 1) : 0;
      out.push({ kind: "hunk", text: raw });
    } else if (a >= endA && b >= endB && /^(diff --git|index |--- |\+\+\+ |new file|deleted file|similarity|rename |old mode|new mode|Binary)/.test(raw)) {
      out.push({ kind: "meta", text: raw });
    } else if (raw.startsWith("+")) {
      out.push({ kind: "add", text: raw.slice(1), b: b++ });
    } else if (raw.startsWith("-")) {
      out.push({ kind: "del", text: raw.slice(1), a: a++ });
    } else if (raw.startsWith(" ")) {
      out.push({ kind: "ctx", text: raw.slice(1), a: a++, b: b++ });
    } else {
      out.push({ kind: "ctx", text: raw });
    }
  }
  while (out.length && out[out.length - 1].kind === "ctx" && !out[out.length - 1].text) out.pop();
  return out;
}

export const lineSide = (l: DiffLine): "old" | "new" => (l.kind === "del" ? "old" : "new");

export const lineNo = (l: DiffLine): number | undefined => (l.kind === "del" ? l.a : l.b);

const commentable = (l: DiffLine) => (l.kind === "add" || l.kind === "del" || l.kind === "ctx") && lineNo(l) !== undefined;

interface Props {
  diff: string;
  empty?: string;
  onComment?: (l: DiffLine) => void;
  below?: (l: DiffLine) => ReactNode;
}

export function DiffView({ diff, empty = "No changes.", onComment, below }: Props) {
  const lines = useMemo(() => parseDiff(diff ?? ""), [diff]);
  if (!diff?.trim()) return <div className="muted pad">{empty}</div>;
  return (
    <div className="diff selectable">
      {lines.map((l, i) => {
        if (l.kind === "meta") return null;
        if (l.kind === "hunk")
          return (
            <div key={i} className="diff-line hunk">
              <span className="diff-text">{l.text}</span>
            </div>
          );
        const can = !!onComment && commentable(l);
        const extra = below && commentable(l) ? below(l) : null;
        return (
          <Fragment key={i}>
            <div className={`diff-line ${l.kind}${can ? " commentable" : ""}`}>
              {can && (
                <button className="diff-add-comment" aria-label={`Comment on ${l.kind === "del" ? "removed " : ""}line ${lineNo(l)}`} onClick={() => onComment!(l)}>
                  +
                </button>
              )}
              <span className="diff-no">{l.kind === "add" ? "" : (l.a ?? "")}</span>
              <span className="diff-no">{l.kind === "del" ? "" : (l.b ?? "")}</span>
              <span className="diff-sign">{l.kind === "add" ? "+" : l.kind === "del" ? "-" : ""}</span>
              <span className="diff-text">{l.text || " "}</span>
            </div>
            {extra ? <div className="diff-below">{extra}</div> : null}
          </Fragment>
        );
      })}
    </div>
  );
}
