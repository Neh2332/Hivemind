import { statusLook, type StatusKind } from "@/lib/status";
import "./controls.css";

export function Status({ status, kind }: { status: string; kind?: StatusKind }) {
  const { symbol, word, tone } = statusLook(status, kind);
  return (
    <span className={`hv-status is-${tone}`}>
      <span aria-hidden="true">{symbol}</span> {word}
    </span>
  );
}
