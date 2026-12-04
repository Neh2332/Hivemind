import { create } from "zustand";
import { isAgentTool } from "./derive";
import { useChat } from "./store";

interface Picked {
  ids: Record<string, string>;
  pick: (slug: string, id: string | null) => void;
}

export const usePicked = create<Picked>()((set) => ({
  ids: {},
  pick: (slug, id) =>
    set((s) => {
      const { [slug]: _old, ...rest } = s.ids;
      return { ids: id ? { ...rest, [slug]: id } : rest };
    }),
}));

export function useRoot(slug: string): string | null {
  const id = usePicked((s) => s.ids[slug]);
  const item = useChat((s) => (id ? s.chats[slug]?.items[id] : undefined));
  return id && item && isAgentTool(item) ? id : null;
}
