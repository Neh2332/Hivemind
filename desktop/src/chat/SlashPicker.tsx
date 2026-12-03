import type { SlashCommand, SlashList } from "./slash";

export const slashOptionId = (i: number) => `slash-option-${i}`;
export const SLASH_LISTBOX = "slash-listbox";

interface Props {
  list: SlashList;
  shown: SlashCommand[];
  active: number;
  onActive: (i: number) => void;
  onPick: (name: string) => void;
}

export function SlashPicker({ list, shown, active, onActive, onPick }: Props) {
  const note = list.failed ? "Could not load commands." : list.loading && !list.commands.length ? "Loading commands…" : !shown.length ? "No commands match." : "";
  return (
    <div className="composer-picker">
      <div className="composer-note">Commands</div>
      {note && (
        <div className="composer-note" role="status">
          {note}
        </div>
      )}
      {shown.length > 0 && (
        <div role="listbox" id={SLASH_LISTBOX} aria-label="Commands">
          {shown.map((c, i) => (
            <div key={c.name} id={slashOptionId(i)} role="option" aria-selected={i === active} className={`composer-option${i === active ? " active" : ""}`} onMouseEnter={() => onActive(i)} onClick={() => onPick(c.name)}>
              <span>/{c.name}</span>
              {c.aliases?.length ? <span className="composer-muted"> also {c.aliases.map((a) => `/${a}`).join(", ")}</span> : null}
              {c.hint ? <span className="composer-muted"> {c.hint}</span> : null}
              {c.description ? <span className="composer-muted"> {c.description}</span> : null}
              <span className="composer-muted"> ({c.source})</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
