import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { queryClient } from "./queries";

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

const CACHE_MS = 5 * 60_000;

export const slashQueryOf = (text: string): string | null => (/^\/[^\s]*$/.test(text) ? text.slice(1) : null);

export function filterCommands(all: SlashCommand[], query: string): SlashCommand[] {
  const q = query.toLowerCase();
  if (!q) return all;
  const names = (c: SlashCommand) => [c.name, ...(c.aliases ?? [])].map((n) => n.toLowerCase());
  const prefix = all.filter((c) => names(c).some((n) => n.startsWith(q)));
  const rest = all.filter((c) => !prefix.includes(c) && names(c).some((n) => n.includes(q)));
  return [...prefix, ...rest];
}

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
