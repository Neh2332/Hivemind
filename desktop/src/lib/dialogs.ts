import { create } from "zustand";

export interface ConfirmRequest {
  title: string;
  body?: string;
  confirmLabel?: string;
  tone?: "default" | "danger" | "warning";
  input?: { label: string; placeholder?: string; multiline?: boolean };
}

export type NamedDialog = "new-task" | "new-workspace" | "connect-claude" | "shortcuts" | "quick-note" | "new-bead" | "gelato-ask";

export interface NewPrRequest {
  head?: string;
  base?: string;
}

interface DialogState {
  confirm: (ConfirmRequest & { resolve: (value: string | null) => void }) | null;
  named: NamedDialog | null;
  newPr: NewPrRequest | null;
  openNamed: (d: NamedDialog | null) => void;
  openNewPr: (req: NewPrRequest | null) => void;
}

export const useDialogs = create<DialogState>((set) => ({
  confirm: null,
  named: null,
  newPr: null,
  openNamed: (named) => set({ named }),
  openNewPr: (newPr) => set({ newPr }),
}));

export function ask(req: ConfirmRequest): Promise<string | null> {
  return new Promise((resolve) => {
    useDialogs.setState({
      confirm: {
        ...req,
        resolve: (value) => {
          useDialogs.setState({ confirm: null });
          resolve(value);
        },
      },
    });
  });
}

export async function confirm(req: ConfirmRequest): Promise<boolean> {
  return (await ask(req)) !== null;
}

export async function prompt(req: ConfirmRequest & { input: NonNullable<ConfirmRequest["input"]> }): Promise<string | null> {
  const value = await ask(req);
  return value && value.trim() ? value.trim() : null;
}
