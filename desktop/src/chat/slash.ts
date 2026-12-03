import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { queryClient } from "@/lib/queries";

export interface SlashCommand {
  name: string;
  description: string;
  hint?: string;
  source: string;
  aliases?: string[];
  opens?: "dialog" | "output" | "turn";
}

export interface SlashList {
  commands: SlashCommand[];
  loading: boolean;
  failed: boolean;
}

export type SlashAction =
  | { kind: "model" }
  | { kind: "new" }
  | { kind: "mode"; mode?: string }
  | { kind: "prompt" }
  | { kind: "terminal" };

const CACHE_MS = 5 * 60_000;

const NEW_NAMES = new Set(["clear", "new", "reset"]);
const TERMINAL_ONLY = new Set(["config", "settings", "login", "logout", "doctor", "terminal-setup", "vim"]);

export const slashQueryOf = (text: string): string | null => (/^\/[^\s]*$/.test(text) ? text.slice(1) : null);

export function filterCommands(all: SlashCommand[], query: string): SlashCommand[] {
  const q = query.toLowerCase();
  if (!q) return all;
  const names = (c: SlashCommand) => [c.name, ...(c.aliases ?? [])].map((n) => n.toLowerCase());
  const prefix = all.filter((c) => names(c).some((n) => n.startsWith(q)));
  const rest = all.filter((c) => !prefix.includes(c) && names(c).some((n) => n.includes(q)));
  return [...prefix, ...rest];
}

export function slashAction(name: string, commands: SlashCommand[] = []): SlashAction {
  const n = name.replace(/^\//, "").toLowerCase();
  const row = commands.find((c) => c.name.toLowerCase() === n || (c.aliases ?? []).some((a) => a.toLowerCase() === n));
  const base = (row?.name ?? n).toLowerCase();
  if (base === "model") return { kind: "model" };
  if (NEW_NAMES.has(n) || NEW_NAMES.has(base)) return { kind: "new" };
  if (base === "permissions") return { kind: "mode" };
  if (base === "plan") return { kind: "mode", mode: "plan" };
  if (base === "compact") return { kind: "prompt" };
  if (TERMINAL_ONLY.has(n) || TERMINAL_ONLY.has(base)) return { kind: "terminal" };
  if (row?.source === "built-in" && row.opens === "dialog") return { kind: "terminal" };
  return { kind: "prompt" };
}

export const terminalNeeded = (name: string) =>
  `/${name.replace(/^\//, "")} needs Claude Code's own terminal. Open a shell and run claude there.`;

export function useSlashCommands(slug: string, enabled: boolean): SlashList {
  const q = useQuery(
    {
      queryKey: ["slash-commands", slug],
      queryFn: () => api().get<{ commands?: SlashCommand[] }>(`/api/claude/ws/${encodeURIComponent(slug)}/commands`),
      enabled,
      staleTime: 0,
      gcTime: CACHE_MS,
      retry: false,
    },
    queryClient,
  );
  return { commands: q.data?.commands ?? [], loading: q.isFetching && !q.data, failed: q.isError && !q.data };
}
