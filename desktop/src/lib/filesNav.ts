import { create } from "zustand";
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
    set({ path, line });
    useApp.getState().setView("files");
  },
  clear: () => set({ path: null, line: null }),
}));
