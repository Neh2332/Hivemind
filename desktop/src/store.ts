import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";
import { guarded } from "@/lib/leaveGuard";

export const VIEW_IDS = ["chat", "home", "team", "board", "build", "review", "plans", "activity", "channels", "notes", "git", "github", "files", "memory", "security", "settings", "gelato", "gelato-area", "gelato-drafts", "gelato-skills"] as const;

export type ViewId = (typeof VIEW_IDS)[number];

export const ZOOM_MIN = 0.8;
export const ZOOM_MAX = 3;

export type MotionPref = "system" | "reduce" | "full";

const isViewId = (id: unknown): id is ViewId => (VIEW_IDS as readonly unknown[]).includes(id);

export type ThemePref = "dark" | "light" | "system";
export type PanelMode = "right" | "bottom" | "hidden" | "max";
export type DiffStyle = "unified" | "split";
export type PaletteMode = "commands" | "workspaces" | "tasks";

const safeStorage: StateStorage = {
  getItem: (name) => {
    try {
      return localStorage.getItem(name);
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    try {
      localStorage.setItem(name, value);
    } catch {
      return;
    }
  },
  removeItem: (name) => {
    try {
      localStorage.removeItem(name);
    } catch {
      return;
    }
  },
};

interface AppState {
  slug: string | null;
  view: ViewId;
  theme: ThemePref;
  themeId: string;
  uiFont: string;
  codeFont: string;
  diffStyle: DiffStyle;
  setDiffStyle: (style: DiffStyle) => void;
  panelMode: PanelMode;
  panelSize: number;
  openTask: number | null;
  toolsOpen: boolean;
  setToolsOpen: (open: boolean) => void;
  palette: PaletteMode | null;
  recent: string[];
  remoteControl: boolean;
  terminalFontSize: number;
  widths: Record<string, number>;
  overflowTips: boolean;
  approvalChime: boolean;
  setApprovalChime: (on: boolean) => void;
  finishChime: boolean;
  setFinishChime: (on: boolean) => void;
  setWidth: (id: string, width: number) => void;
  resetWidths: () => void;
  setOverflowTips: (on: boolean) => void;
  openWorkspace: (slug: string | null) => void;
  setView: (view: ViewId) => void;
  setTheme: (theme: ThemePref) => void;
  setThemeId: (id: string) => void;
  setUiFont: (font: string) => void;
  setCodeFont: (font: string) => void;
  setPanelMode: (mode: PanelMode) => void;
  setPanelSize: (size: number) => void;
  showTask: (id: number | null) => void;
  setPalette: (mode: PaletteMode | null) => void;
  setRemoteControl: (on: boolean) => void;
  setTerminalFontSize: (size: number) => void;
  zoom: number;
  setZoom: (zoom: number) => void;
  screenReader: boolean;
  setScreenReader: (on: boolean) => void;
  motion: MotionPref;
  setMotion: (motion: MotionPref) => void;
  glass: boolean;
  setGlass: (on: boolean) => void;
  themeNotice: boolean;
  clearThemeNotice: () => void;
}

export const useApp = create<AppState>()(
  persist(
    (set, get) => ({
      slug: null,
      view: "home",
      theme: "dark",
      themeId: "night",
      uiFont: "",
      codeFont: "",
      diffStyle: "unified",
      setDiffStyle: (diffStyle) => set({ diffStyle }),
      panelMode: "hidden",
      panelSize: 0.42,
      openTask: null,
      toolsOpen: false,
      setToolsOpen: (toolsOpen) => set({ toolsOpen }),
      palette: null,
      recent: [],
      remoteControl: false,
      terminalFontSize: 13,
      widths: {},
      overflowTips: true,
      approvalChime: true,
      setApprovalChime: (approvalChime) => set({ approvalChime }),
      finishChime: true,
      setFinishChime: (finishChime) => set({ finishChime }),
      setWidth: (id, width) => set({ widths: { ...get().widths, [id]: Math.round(width) } }),
      resetWidths: () => set({ widths: {} }),
      setOverflowTips: (overflowTips) => set({ overflowTips }),
      openWorkspace: (slug) => {
        const go = () => {
          const recent = slug ? [slug, ...get().recent.filter((s) => s !== slug)].slice(0, 8) : get().recent;
          set({ slug, recent, openTask: null, view: slug ? (get().view === "home" ? "chat" : get().view) : "home" });
        };
        if (slug === get().slug) go();
        else guarded(go);
      },
      setView: (view) => (view === get().view || !isViewId(view) ? undefined : guarded(() => set({ view }))),
      setTheme: (theme) => set({ theme }),
      setThemeId: (themeId) => set({ themeId }),
      setUiFont: (font) => set({ uiFont: font.slice(0, 200) }),
      setCodeFont: (font) => set({ codeFont: font.slice(0, 200) }),
      setPanelMode: (panelMode) => (panelMode === "max" ? guarded(() => set({ view: "chat" })) : set({ panelMode })),
      setPanelSize: (size) => set({ panelSize: Math.min(0.8, Math.max(0.2, size)) }),
      showTask: (openTask) => set({ openTask }),
      setPalette: (palette) => set({ palette }),
      setRemoteControl: (remoteControl) => set({ remoteControl }),
      setTerminalFontSize: (terminalFontSize) => set({ terminalFontSize: Math.min(24, Math.max(9, terminalFontSize)) }),
      zoom: 1,
      setZoom: (zoom) => set({ zoom: Number.isFinite(zoom) ? Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom)) * 10) / 10 : 1 }),
      screenReader: false,
      setScreenReader: (screenReader) => set({ screenReader }),
      motion: "system",
      setMotion: (motion) => set({ motion }),
      glass: true,
      setGlass: (glass) => set({ glass }),
      themeNotice: false,
      clearThemeNotice: () => set({ themeNotice: false }),
    }),
    {
      name: "hivemind.app",
      version: 3,
      migrate: (persisted, from) => {
        let state = { ...(persisted as Record<string, unknown>) };
        if (from < 1 && state.panelMode === "max") state = { ...state, view: "chat", panelMode: "hidden" };
        if (from < 2) {
          const { claudeView, drafts, promptHistory, ...rest } = state;
          state = rest;
        }
        if (from < 3) {
          if (state.themeId === undefined || state.themeId === "hivemind") state = { ...state, themeId: "night", themeNotice: true };
          if (!isViewId(state.view)) state = { ...state, view: "home" };
        }
        return state as unknown as AppState;
      },
      storage: createJSONStorage(() => safeStorage),
      partialize: (s) => ({
        slug: s.slug,
        view: s.view,
        theme: s.theme,
        themeId: s.themeId,
        uiFont: s.uiFont,
        codeFont: s.codeFont,
        diffStyle: s.diffStyle,
        panelMode: s.panelMode,
        panelSize: s.panelSize,
        recent: s.recent,
        remoteControl: s.remoteControl,
        terminalFontSize: s.terminalFontSize,
        widths: s.widths,
        overflowTips: s.overflowTips,
        approvalChime: s.approvalChime,
        finishChime: s.finishChime,
        zoom: s.zoom,
        screenReader: s.screenReader,
        motion: s.motion,
        glass: s.glass,
        themeNotice: s.themeNotice,
      }),
    },
  ),
);
