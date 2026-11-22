import type { SlashCommand, SlashList } from "@/lib/slash";

export const slashOptionId = (i: number) => `slash-option-${i}`;

interface Props {
  list: SlashList;
  shown: SlashCommand[];
  active: number;
  onActive: (i: number) => void;
  onPick: (name: string) => void;
}

const MUTED = { color: "var(--muted)" } as const;

export function SlashPicker({ list, shown, active, onActive, onPick }: Props) {
  const note = list.failed ? "Could not load commands." : list.loading && !list.commands.length ? "Loading commands…" : !shown.length ? "No commands match." : "";
  return (
    <div className="mention-picker" role="listbox" id="slash-listbox" aria-label="Commands" onMouseDown={(e) => e.preventDefault()}>
      <div className="mention-note" role="presentation">
        Commands
      </div>
      {note && (
        <div className="mention-note" role="status">
          {note}
        </div>
      )}
      {shown.map((c, i) => (
        <div key={c.name} id={slashOptionId(i)} role="option" aria-selected={i === active} className={`mention-option${i === active ? " active" : ""}`} onMouseEnter={() => onActive(i)} onClick={() => onPick(c.name)}>
          <span>/{c.name}</span>
          {c.aliases?.length ? <span style={MUTED}> also {c.aliases.map((a) => `/${a}`).join(", ")}</span> : null}
          {c.hint ? <span style={MUTED}> {c.hint}</span> : null}
          {c.description ? <span style={MUTED}> {c.description}</span> : null}
          <span style={MUTED}> ({c.source})</span>
        </div>
      ))}
    </div>
  );
}
