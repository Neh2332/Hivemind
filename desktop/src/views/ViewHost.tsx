import { type ComponentType, type ReactNode, useEffect } from "react";
import type { ViewId } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { useApp } from "@/store";
import { useGelatoOn } from "@/lib/gelato";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { useToolkit } from "@/lib/toolkit";
import { ActivityView } from "./ActivityView";
import { BoardView } from "./BoardView";
import { BuildView } from "./BuildView";
import { ChannelsView } from "./ChannelsView";
import { FilesView } from "./FilesView";
import { GelatoArea } from "./gelato/GelatoArea";
import { GelatoDrafts } from "./gelato/GelatoDrafts";
import { GelatoOverview } from "./gelato/GelatoOverview";
import { GelatoSkills } from "./gelato/GelatoSkills";
import { GelatoOff, GelatoWaiting } from "./gelato/GelatoStates";
import { GitHubView } from "./GitHubView";
import { GitView } from "./GitView";
import { HomeView } from "./HomeView";
import { MemoryView } from "./MemoryView";
import { NotesView } from "./NotesView";
import { PlansView } from "./PlansView";
import { viewMeta } from "./registry";
import { ReviewView } from "./ReviewView";
import { SecurityView } from "./SecurityView";
import { SettingsView } from "./SettingsView";
import { TeamView } from "./TeamView";

const ChatSlot = () => null;

const VIEWS: Record<ViewId, ComponentType> = {
  chat: ChatSlot,
  home: HomeView,
  team: TeamView,
  board: BoardView,
  build: BuildView,
  review: ReviewView,
  plans: PlansView,
  activity: ActivityView,
  channels: ChannelsView,
  notes: NotesView,
  git: GitView,
  github: GitHubView,
  files: FilesView,
  memory: MemoryView,
  security: SecurityView,
  settings: SettingsView,
  gelato: GelatoOverview,
  "gelato-area": GelatoArea,
  "gelato-drafts": GelatoDrafts,
  "gelato-skills": GelatoSkills,
};

function GelatoGate({ slug, children }: { slug: string | null; children: ReactNode }) {
  const { data, error, refetch } = useToolkit(slug);
  const on = useGelatoOn(slug);
  if (!data) return <GelatoWaiting error={error} retry={() => void refetch()} />;
  return on ? children : <GelatoOff />;
}

export function ViewHost() {
  const { view, slug, setView } = useApp(useShallow((s) => ({ view: s.view, slug: s.slug, setView: s.setView })));
  const meta = viewMeta(view);
  const blocked = meta.needsWorkspace && !slug;
  useEffect(() => {
    if (blocked) setView("home");
  }, [blocked, setView]);
  if (blocked) return null;
  const View = VIEWS[view] ?? HomeView;
  const key = `${view}-${slug ?? ""}`;
  const page = <View key={key} />;
  return <ErrorBoundary key={key}>{meta.toolkit === "gelato" ? <GelatoGate slug={slug}>{page}</GelatoGate> : page}</ErrorBoundary>;
}
