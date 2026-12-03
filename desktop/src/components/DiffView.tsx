import { Fragment, type ReactNode, useMemo } from "react";
import { useApp } from "@/store";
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
  while (out.length && out[out.length - 1].kind === "ctx" && !out[out.length - 1].text && out[out.length - 1].a === undefined) out.pop();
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

type Row = { hunk: DiffLine } | { left?: DiffLine; right?: DiffLine };

export function splitRows(lines: DiffLine[]): Row[] {
  const rows: Row[] = [];
  let dels: DiffLine[] = [];
  let adds: DiffLine[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++) rows.push({ left: dels[i], right: adds[i] });
    dels = [];
    adds = [];
  };
  for (const l of lines) {
    if (l.kind === "del") dels.push(l);
    else if (l.kind === "add") adds.push(l);
    else {
      flush();
      if (l.kind === "hunk") rows.push({ hunk: l });
      else if (l.kind === "ctx") rows.push({ left: l, right: l });
    }
  }
  flush();
  return rows;
}

const SIGN = { add: ["+", " added"], del: ["-", " removed"] } as const;

function Sign({ l }: { l: DiffLine }) {
  const sign = l.kind === "add" || l.kind === "del" ? SIGN[l.kind] : null;
  return (
    <span className="diff-sign">
      {sign?.[0]}
      {sign && <span className="sr-only">{sign[1]}</span>}
    </span>
  );
}

export function DiffView({ diff, empty = "No changes.", onComment, below }: Props) {
  const split = useApp((s) => s.diffStyle) === "split";
  const lines = useMemo(() => parseDiff(diff ?? ""), [diff]);
  const rows = useMemo(() => (split ? splitRows(lines) : []), [split, lines]);
  if (!diff?.trim()) return <div className="muted pad">{empty}</div>;

  const hunkLine = (l: DiffLine, key: number) => (
    <div key={key} className="diff-line hunk">
      <span className="diff-text">{l.text}</span>
    </div>
  );

  const button = (l: DiffLine) => (
    <button className="diff-add-comment" aria-label={`Comment on ${l.kind === "del" ? "removed " : ""}line ${lineNo(l)}`} onClick={() => onComment!(l)}>
      +
    </button>
  );

  if (split)
    return (
      <div className="diff diff-split selectable" data-scroll-2d="">
        {rows.map((r, i) => {
          if ("hunk" in r) return hunkLine(r.hunk, i);
          const cell = (l: DiffLine | undefined, side: "left" | "right") => {
            if (!l) return <div className="diff-line diff-cell blank" />;
            const can = !!onComment && commentable(l) && (side === "right" || l.kind === "del");
            const number = side === "left" ? l.a : l.b;
            return (
              <div className={`diff-line diff-cell ${l.kind}${can ? " commentable" : ""}`}>
                {can && button(l)}
                <span className="diff-no">{number ?? ""}</span>
                <Sign l={l} />
                <span className="diff-text">{l.text || " "}</span>
              </div>
            );
          };
          const extras = below ? [r.left, r.right === r.left ? undefined : r.right].map((l) => (l && commentable(l) ? below(l) : null)).filter(Boolean) : [];
          return (
            <Fragment key={i}>
              <div className="diff-row">
                {cell(r.left, "left")}
                {cell(r.right, "right")}
              </div>
              {extras.map((e, j) => (
                <div key={j} className="diff-below">
                  {e}
                </div>
              ))}
            </Fragment>
          );
        })}
      </div>
    );

  return (
    <div className="diff selectable" data-scroll-2d="">
      {lines.map((l, i) => {
        if (l.kind === "meta") return null;
        if (l.kind === "hunk") return hunkLine(l, i);
        const can = !!onComment && commentable(l);
        const extra = below && commentable(l) ? below(l) : null;
        return (
          <Fragment key={i}>
            <div className={`diff-line ${l.kind}${can ? " commentable" : ""}`}>
              {can && button(l)}
              <span className="diff-no">{l.kind === "add" ? "" : (l.a ?? "")}</span>
              <span className="diff-no">{l.kind === "del" ? "" : (l.b ?? "")}</span>
              <Sign l={l} />
              <span className="diff-text">{l.text || " "}</span>
            </div>
            {extra ? <div className="diff-below">{extra}</div> : null}
          </Fragment>
        );
      })}
    </div>
  );
}
