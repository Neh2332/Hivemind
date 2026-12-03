import { create } from "zustand";

interface ChangesStore {
  open: Record<string, boolean>;
  at: { slug: string; path: string; n: number } | null;
  toggle: (slug: string) => void;
  setOpen: (slug: string, open: boolean) => void;
  openAt: (slug: string, path: string) => void;
}

export const useChanges = create<ChangesStore>()((set) => ({
  open: {},
  at: null,
  toggle: (slug) => set((s) => ({ open: { ...s.open, [slug]: !s.open[slug] }, at: null })),
  setOpen: (slug, open) => set((s) => ({ open: { ...s.open, [slug]: open }, at: null })),
  openAt: (slug, path) => set((s) => ({ open: { ...s.open, [slug]: true }, at: { slug, path, n: (s.at?.n ?? 0) + 1 } })),
}));
