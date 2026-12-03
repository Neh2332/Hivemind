import { useEffect, useRef, useState } from "react";
import { api, ws } from "@/lib/api";

const DEBOUNCE_MS = 150;

export interface Mention {
  start: number;
  query: string;
}

export function findMention(text: string, caret: number): Mention | null {
  const m = /(^|\s)@([^\s@]*)$/.exec(text.slice(0, caret));
  return m ? { start: caret - m[2].length - 1, query: m[2] } : null;
}

export interface FileFind {
  paths: string[];
  loading: boolean;
  failed: boolean;
}

export function useFileFind(slug: string, query: string, enabled: boolean): FileFind {
  const [found, setFound] = useState<FileFind>({ paths: [], loading: false, failed: false });
  const seq = useRef(0);

  useEffect(() => {
    const mine = ++seq.current;
    if (!enabled || !query) {
      setFound({ paths: [], loading: false, failed: false });
      return;
    }
    setFound((f) => ({ ...f, loading: true, failed: false }));
    const t = setTimeout(() => {
      api()
        .get<{ paths: string[] }>(`${ws(slug)}/files/find?q=${encodeURIComponent(query)}`)
        .then((r) => {
          if (mine === seq.current) setFound({ paths: r?.paths ?? [], loading: false, failed: false });
        })
        .catch(() => {
          if (mine === seq.current) setFound({ paths: [], loading: false, failed: true });
        });
    }, DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [slug, query, enabled]);

  return found;
}

export const optionId = (i: number) => `mention-option-${i}`;
export const MENTION_LISTBOX = "mention-listbox";

interface Props {
  query: string;
  find: FileFind;
  active: number;
  onActive: (i: number) => void;
  onPick: (path: string) => void;
}

export function MentionPicker({ query, find, active, onActive, onPick }: Props) {
  const note = !query ? "Type to search this workspace's files." : find.failed ? "Could not search files." : find.loading && !find.paths.length ? "Searching…" : !find.paths.length ? "No files match." : "";
  return (
    <div className="composer-picker">
      {note && (
        <div className="composer-note" role="status">
          {note}
        </div>
      )}
      {find.paths.length > 0 && (
        <div role="listbox" id={MENTION_LISTBOX} aria-label="Files in this workspace">
          {find.paths.map((p, i) => (
            <div key={p} id={optionId(i)} role="option" aria-selected={i === active} className={`composer-option${i === active ? " active" : ""}`} onMouseEnter={() => onActive(i)} onClick={() => onPick(p)}>
              {p}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
