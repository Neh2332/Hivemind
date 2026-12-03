import { create } from "zustand";
import { persist } from "zustand/middleware";

export const DRAFT_KEY = "hivemind-chat-drafts";
export const MAX_DRAFT = 20_000;
export const MAX_DRAFTS = 30;

export interface Draft {
  text: string;
  attachments: string[];
}

type Patch = Partial<Draft> | ((draft: Draft) => Partial<Draft>);

interface DraftStore {
  drafts: Record<string, Draft>;
  update: (slug: string, patch: Patch) => void;
  clear: (slug: string) => void;
}

const EMPTY: Draft = { text: "", attachments: [] };

const valid = (v: unknown): v is Draft =>
  !!v && typeof v === "object" && typeof (v as Draft).text === "string" && Array.isArray((v as Draft).attachments) && (v as Draft).attachments.every((a) => typeof a === "string");

const capped = (d: Draft): Draft => ({ text: d.text.slice(0, MAX_DRAFT), attachments: d.attachments });

const newest = (drafts: Record<string, Draft>) => Object.fromEntries(Object.entries(drafts).slice(-MAX_DRAFTS));

export const useDrafts = create<DraftStore>()(
  persist(
    (set) => ({
      drafts: {},
      update: (slug, patch) =>
        set((s) => {
          const cur = s.drafts[slug] ?? EMPTY;
          const next = { ...cur, ...(typeof patch === "function" ? patch(cur) : patch) };
          const { [slug]: _old, ...rest } = s.drafts;
          return { drafts: next.text || next.attachments.length ? newest({ ...rest, [slug]: next }) : rest };
        }),
      clear: (slug) =>
        set((s) => {
          const { [slug]: _old, ...rest } = s.drafts;
          return { drafts: rest };
        }),
    }),
    {
      name: DRAFT_KEY,
      version: 1,
      partialize: (s) => ({ drafts: newest(Object.fromEntries(Object.entries(s.drafts).map(([k, d]) => [k, capped(d)]))) }),
      merge: (persisted, current) => {
        const raw = (persisted as { drafts?: unknown } | null)?.drafts;
        const entries = raw && typeof raw === "object" ? Object.entries(raw).filter(([, d]) => valid(d)) : [];
        return { ...current, drafts: newest(Object.fromEntries(entries.map(([k, d]) => [k, capped(d as Draft)]))) };
      },
    },
  ),
);

export const draftOf = (slug: string): Draft => useDrafts.getState().drafts[slug] ?? EMPTY;
