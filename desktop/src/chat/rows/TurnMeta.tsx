import { memo } from "react";
import { formatElapsed, sameModel, statText, type DiffStat } from "../derive";
import type { ChatItem } from "../types";

const tokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

const cost = (usd: number) => (usd > 0 && usd < 0.01 ? "<$0.01" : `$${usd.toFixed(2)}`);

interface Props {
  item: ChatItem;
  stat: DiffStat;
  answeredBy: string | null;
  selectedModel: string;
  latest?: boolean;
}

const same = (a: Props, b: Props) =>
  a.item === b.item && a.answeredBy === b.answeredBy && a.selectedModel === b.selectedModel && a.latest === b.latest && a.stat.add === b.stat.add && a.stat.del === b.stat.del && a.stat.files === b.stat.files;

export const TurnMeta = memo(function TurnMeta({ item, stat, answeredBy, selectedModel, latest }: Props) {
  const m = item.meta ?? {};
  const parts: string[] = [];
  if (m.duration_ms) parts.push(formatElapsed(m.duration_ms));
  if (m.input_tokens || m.output_tokens) parts.push(`${tokens(m.input_tokens ?? 0)} in, ${tokens(m.output_tokens ?? 0)} out`);
  if (m.cost_usd) parts.push(cost(m.cost_usd));
  if (stat.files > 0) parts.push(statText(stat));
  if (answeredBy && !sameModel(answeredBy, selectedModel)) parts.push(`Answered by ${answeredBy}`);
  if (!parts.length) return null;
  return (
    <div className={latest ? "chat-row chat-turn is-latest" : "chat-row chat-turn"}>
      <span className="sr-only">Turn finished: </span>
      {parts.join(" · ")}
    </div>
  );
}, same);
