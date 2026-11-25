import { statusLook, type StatusKind } from "@/lib/status";
import "./controls.css";

export function Status({ status, kind, word, symbol }: { status: string; kind?: StatusKind; word?: string; symbol?: string }) {
  const look = statusLook(status, kind);
  return (
    <span className={`hv-status is-${look.tone}`}>
      <span aria-hidden="true">{symbol ?? look.symbol}</span> {word ?? look.word}
    </span>
  );
}
