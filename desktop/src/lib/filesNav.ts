import { create } from "zustand";
import { guarded } from "@/lib/leaveGuard";
import { useApp } from "@/store";

interface FilesNav {
  path: string | null;
  line: number | null;
  open: (path: string, line?: number | null) => void;
  clear: () => void;
}

export const useFilesNav = create<FilesNav>((set) => ({
  path: null,
  line: null,
  open: (path, line = null) => {
    if (useApp.getState().view === "files") {
      set({ path, line });
      return;
    }
    guarded(() => {
      set({ path, line });
      useApp.setState({ view: "files" });
    });
  },
  clear: () => set({ path: null, line: null }),
}));
