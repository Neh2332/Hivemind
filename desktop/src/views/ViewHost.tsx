import { type ComponentType, type ReactNode, useEffect } from "react";
import type { ViewId } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { useApp } from "@/store";
import { useGelatoOn } from "@/lib/gelato";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { useToolkit } from "@/lib/toolkit";
import { BoardView } from "./BoardView";
import { ContextView } from "./ContextView";
import { EnvironmentView } from "./EnvironmentView";
import { FilesView } from "./FilesView";
import { GelatoArea } from "./gelato/GelatoArea";
import { GelatoDrafts } from "./gelato/GelatoDrafts";
import { GelatoOverview } from "./gelato/GelatoOverview";
import { GelatoSkills } from "./gelato/GelatoSkills";
import { GelatoOff, GelatoWaiting } from "./gelato/GelatoStates";
import { GitHubView } from "./GitHubView";
import { GitView } from "./GitView";
import { HomeColumn } from "./HomeColumn";
import { HistoryView } from "./HistoryView";
import { HomeView } from "./HomeView";
import { InboxView } from "./InboxView";
import { NotesView } from "./NotesView";
import { NotificationsView } from "./NotificationsView";
import { PlansView } from "./PlansView";
import { viewMeta } from "./registry";
import { ReviewView } from "./ReviewView";
import { RunView } from "./RunView";
import { SettingsView } from "./SettingsView";
import { TeamView } from "./TeamView";
import { UsageView } from "./UsageView";

const VIEWS: Record<ViewId, ComponentType> = {
  chat: HomeColumn,
  home: HomeView,
  team: TeamView,
  board: BoardView,
  build: BoardView,
  review: ReviewView,
  plans: PlansView,
  activity: HistoryView,
  channels: TeamView,
  notes: NotesView,
  git: GitView,
  github: GitHubView,
  files: FilesView,
  memory: ContextView,
  security: InboxView,
  settings: SettingsView,
  gelato: GelatoOverview,
  "gelato-area": GelatoArea,
  "gelato-drafts": GelatoDrafts,
  "gelato-skills": GelatoSkills,
  inbox: InboxView,
  run: RunView,
  history: HistoryView,
  context: ContextView,
  usage: UsageView,
  environment: EnvironmentView,
  notifications: NotificationsView,
};

const SAME_PAGE: Partial<Record<ViewId, ViewId>> = { channels: "team", build: "board", security: "inbox", activity: "history", memory: "context" };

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
  const key = `${SAME_PAGE[view] ?? view}-${slug ?? ""}`;
  const page = <View key={key} />;
  return <ErrorBoundary key={key}>{meta.toolkit === "gelato" ? <GelatoGate slug={slug}>{page}</GelatoGate> : page}</ErrorBoundary>;
}
