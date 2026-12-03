import { create } from "zustand";

interface ChatClaims {
  ids: Record<string, string>;
  claim: (owner: string, slug: string, ids: string[]) => void;
  release: (owner: string) => void;
}

export const claimKey = (slug: string, id: string) => `${slug}/${id}`;

const without = (ids: Record<string, string>, owner: string) => Object.fromEntries(Object.entries(ids).filter(([, o]) => o !== owner));

export const useChatClaims = create<ChatClaims>((set) => ({
  ids: {},
  claim: (owner, slug, ids) =>
    set((s) => {
      const next = without(s.ids, owner);
      for (const id of ids) {
        const key = claimKey(slug, id);
        if (!(key in next)) next[key] = owner;
      }
      return { ids: next };
    }),
  release: (owner) => set((s) => ({ ids: without(s.ids, owner) })),
}));
