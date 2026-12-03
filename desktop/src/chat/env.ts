import { createContext, useContext } from "react";
import type { Approval } from "@/lib/types";
import type { Decision } from "./useClaimedApprovals";

export interface Reveal {
  id: string;
  n: number;
}

export interface ChatEnv {
  slug: string;
  root?: string;
  reveal: Reveal | null;
  openChanges: (path?: string) => void;
  focusInput: () => void;
  approvals: Approval[];
  answerApproval: (a: Approval, decision: Decision, always: boolean) => Promise<boolean>;
}

export const ChatEnvContext = createContext<ChatEnv>({ slug: "", reveal: null, openChanges: () => {}, approvals: [], answerApproval: async () => false, focusInput: () => {} });

export const useChatEnv = () => useContext(ChatEnvContext);
