import { createContext, useContext } from "react";

export interface Reveal {
  id: string;
  n: number;
}

export interface ChatEnv {
  slug: string;
  root?: string;
  reveal: Reveal | null;
  openChanges: (path?: string) => void;
}

export const ChatEnvContext = createContext<ChatEnv>({ slug: "", reveal: null, openChanges: () => {} });

export const useChatEnv = () => useContext(ChatEnvContext);
