import { useCallback, useEffect, useRef, useState } from "react";
import { api, ws } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { errorText, toast } from "@/lib/toast";

export interface NoteMeta {
  id: string;
  title: string;
  updated: number;
  preview: string;
  size: number;
}

interface Note extends NoteMeta {
  body: string;
}

export type SaveState = "saved" | "dirty" | "saving" | "error";

export const SAVE_SYMBOL: Record<SaveState, string> = { saved: "✓", dirty: "●", saving: "↻", error: "✕" };

export const saveStatus = (state: SaveState, savedAt: number | null) =>
  state === "saving" ? "Saving…" : state === "dirty" ? "Unsaved" : state === "error" ? "Not saved" : savedAt ? `Saved ${timeAgo(savedAt)}` : "Saved";

export function useNoteDraft(slug: string, id: string, onSaved: () => void) {
  const base = `${ws(slug)}/notes`;
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [state, setState] = useState<SaveState>("saved");
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ title, body });
  latest.current = { title, body };

  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    api()
      .get<Note>(`${base}/${id}`)
      .then((n) => {
        if (cancelled) return;
        setTitle(n.title);
        setBody(n.body);
        setSavedAt(n.updated);
        setState("saved");
        setLoaded(true);
      })
      .catch((e) => toast("error", "Couldn't open the note", errorText(e)));
    return () => {
      cancelled = true;
    };
  }, [base, id]);

  const save = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setState("saving");
    try {
      const res = await api().request<NoteMeta>("PUT", `${base}/${id}`, latest.current);
      setSavedAt(res.updated);
      setState("saved");
      onSaved();
    } catch (e) {
      setState("error");
      toast("error", "Couldn't save the note", errorText(e));
    }
  }, [base, id, onSaved]);

  const changed = () => {
    setState("dirty");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), 700);
  };

  const cancelSave = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current);
        void api().request("PUT", `${base}/${id}`, latest.current);
      }
    },
    [base, id],
  );

  return { title, body, setTitle, setBody, loaded, state, savedAt, save, changed, cancelSave };
}
