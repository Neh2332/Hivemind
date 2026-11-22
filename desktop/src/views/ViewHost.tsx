import { type ComponentType, useEffect } from "react";
import type { ViewId } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { useApp } from "@/store";
import { ActivityView } from "./ActivityView";
import { BoardView } from "./BoardView";
import { BuildView } from "./BuildView";
import { ChannelsView } from "./ChannelsView";
import { FilesView } from "./FilesView";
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
};

export function ViewHost() {
  const { view, slug, setView } = useApp(useShallow((s) => ({ view: s.view, slug: s.slug, setView: s.setView })));
  const meta = viewMeta(view);
  const blocked = meta.needsWorkspace && !slug;
  useEffect(() => {
    if (blocked) setView("home");
  }, [blocked, setView]);
  if (blocked) return null;
  const View = VIEWS[view] ?? HomeView;
  return <View key={`${view}-${slug ?? ""}`} />;
}
