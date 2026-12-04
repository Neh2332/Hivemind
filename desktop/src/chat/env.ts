import { createContext, useContext } from "react";
import type { Approval } from "@/lib/types";
import type { Decision } from "./useClaimedApprovals";

export interface ChatEnv {
  slug: string;
  root?: string;
  openChanges: (path?: string) => void;
  focusInput: () => void;
  approvals: Approval[];
  answerApproval: (a: Approval, decision: Decision, always: boolean) => Promise<boolean>;
}

export const ChatEnvContext = createContext<ChatEnv>({ slug: "", openChanges: () => {}, approvals: [], answerApproval: async () => false, focusInput: () => {} });

export const useChatEnv = () => useContext(ChatEnvContext);
