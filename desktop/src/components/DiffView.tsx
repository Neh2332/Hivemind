import { useMemo } from "react";
import "./DiffView.css";

type Line = { kind: "add" | "del" | "hunk" | "meta" | "ctx"; text: string; a?: number; b?: number };

function parse(diff: string): Line[] {
  const out: Line[] = [];
  let a = 0;
  let b = 0;
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("@@")) {
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(raw);
      a = m ? Number(m[1]) : 0;
      b = m ? Number(m[2]) : 0;
      out.push({ kind: "hunk", text: raw });
    } else if (/^(diff --git|index |--- |\+\+\+ |new file|deleted file|similarity|rename |old mode|new mode|Binary)/.test(raw)) {
      out.push({ kind: "meta", text: raw });
    } else if (raw.startsWith("+")) {
      out.push({ kind: "add", text: raw.slice(1), b: b++ });
    } else if (raw.startsWith("-")) {
      out.push({ kind: "del", text: raw.slice(1), a: a++ });
    } else {
      out.push({ kind: "ctx", text: raw.startsWith(" ") ? raw.slice(1) : raw, a: a++, b: b++ });
    }
  }
  while (out.length && out[out.length - 1].kind === "ctx" && !out[out.length - 1].text) out.pop();
  return out;
}

export function DiffView({ diff, empty = "No changes." }: { diff: string; empty?: string }) {
  const lines = useMemo(() => parse(diff ?? ""), [diff]);
  if (!diff?.trim()) return <div className="muted pad">{empty}</div>;
  return (
    <div className="diff selectable">
      {lines.map((l, i) =>
        l.kind === "meta" ? null : l.kind === "hunk" ? (
          <div key={i} className="diff-line hunk">
            <span className="diff-text">{l.text}</span>
          </div>
        ) : (
          <div key={i} className={`diff-line ${l.kind}`}>
            <span className="diff-no">{l.kind === "add" ? "" : (l.a ?? "")}</span>
            <span className="diff-no">{l.kind === "del" ? "" : (l.b ?? "")}</span>
            <span className="diff-sign">{l.kind === "add" ? "+" : l.kind === "del" ? "-" : ""}</span>
            <span className="diff-text">{l.text || " "}</span>
          </div>
        ),
      )}
    </div>
  );
}
