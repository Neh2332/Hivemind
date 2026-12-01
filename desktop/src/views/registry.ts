import type { ComponentType } from "react";
import { IconBox, IconFolder, IconGitHub, IconHome, IconOptions, IconPlans, IconReview, IconTaskBox, IconTeam, type IconProps } from "@/components/icons";
import type { ViewId } from "@/store";

export type Group = "work" | "code" | "integrations" | "setup";

export interface GroupMeta {
  id: Group;
  title: string;
  firstView: ViewId;
}

export interface NavItem {
  id: string;
  title: string;
  icon: ComponentType<IconProps>;
  view: ViewId;
  views: ViewId[];
  group: Group;
  description: string;
  toolkit?: "gelato";
}

export interface ViewMeta {
  id: ViewId;
  title: string;
  needsWorkspace: boolean;
  shortcut?: string;
  group?: Group;
  description: string;
  toolkit?: "gelato";
}

export const GROUPS: GroupMeta[] = [
  { id: "work", title: "Work", firstView: "chat" },
  { id: "code", title: "Code", firstView: "files" },
  { id: "integrations", title: "Integrations", firstView: "gelato" },
  { id: "setup", title: "Setup", firstView: "settings" },
];

export const VIEWS: ViewMeta[] = [
  { id: "chat", title: "Claude", needsWorkspace: true, group: "work", description: "The manager's Claude terminal" },
  { id: "board", title: "Board", needsWorkspace: true, shortcut: "2", group: "work", description: "Tasks by status" },
  { id: "review", title: "Review", needsWorkspace: true, shortcut: "3", group: "work", description: "Plans and code waiting for you" },
  { id: "plans", title: "Plans", needsWorkspace: true, group: "work", description: "Every plan Claude wrote for this workspace" },
  { id: "build", title: "Build", needsWorkspace: true, group: "work", description: "Workflow buttons, Autopilot and the Beads backlog" },
  { id: "notes", title: "Notepad", needsWorkspace: true, shortcut: "0", group: "work", description: "Your notes, thoughts and ideas for this workspace" },
  { id: "team", title: "Team", needsWorkspace: true, shortcut: "1", group: "work", description: "Manager, team agents and running subagents" },
  { id: "activity", title: "Activity", needsWorkspace: true, shortcut: "4", group: "work", description: "Everything the agents did" },
  { id: "channels", title: "Channels", needsWorkspace: true, shortcut: "5", group: "work", description: "Agent-to-agent messages" },
  { id: "memory", title: "Memory", needsWorkspace: true, shortcut: "9", group: "work", description: "Search what the team has learned" },
  { id: "security", title: "Security", needsWorkspace: true, group: "work", description: "Flagged prompt injections and blocks" },
  { id: "git", title: "Source control", needsWorkspace: true, shortcut: "6", group: "code", description: "Changes, commits and branches" },
  { id: "files", title: "Files", needsWorkspace: true, shortcut: "7", group: "code", description: "Browse and search the workspace" },
  { id: "github", title: "GitHub", needsWorkspace: true, shortcut: "8", group: "code", description: "Actions runs and repositories" },
  { id: "gelato", title: "Gelato", needsWorkspace: true, group: "integrations", toolkit: "gelato", description: "Session, drafts and asking Claude" },
  { id: "gelato-area", title: "Gelato dashboards", needsWorkspace: true, group: "integrations", toolkit: "gelato", description: "Orders, setup, inventory and quotes from the last refresh" },
  { id: "gelato-drafts", title: "Gelato drafts", needsWorkspace: true, group: "integrations", toolkit: "gelato", description: "Changes waiting for you to confirm" },
  { id: "gelato-skills", title: "Gelato skills", needsWorkspace: true, group: "integrations", toolkit: "gelato", description: "Installed Gelato skills, updates and the skill launcher" },
  { id: "home", title: "Workspaces", needsWorkspace: false, description: "Open, create and switch workspaces" },
  { id: "settings", title: "Settings", needsWorkspace: false, group: "setup", description: "Permissions, models, integrations, limits and appearance" },
];

const HOME = VIEWS.find((v) => v.id === "home")!;

export const viewMeta = (id: ViewId): ViewMeta => VIEWS.find((v) => v.id === id) ?? HOME;

const item = (id: string, title: string, icon: NavItem["icon"], view: ViewId, group: Group, views: ViewId[] = [view], toolkit?: "gelato"): NavItem => ({
  id,
  title,
  icon,
  view,
  views,
  group,
  description: viewMeta(view).description,
  toolkit,
});

export const NAV: NavItem[] = [
  item("home", "Home", IconHome, "chat", "work"),
  item("review", "Review", IconReview, "review", "work"),
  item("agents", "Agents", IconTeam, "team", "work", ["team", "channels"]),
  item("plans", "Plans", IconPlans, "plans", "work"),
  item("tasks", "Tasks", IconTaskBox, "board", "work", ["board", "build"]),
  item("workspace", "Workspace", IconFolder, "files", "code"),
  item("github", "GitHub", IconGitHub, "git", "code", ["git", "github"]),
  item("gelato", "Gelato Connect", IconBox, "gelato", "integrations", ["gelato", "gelato-area", "gelato-drafts", "gelato-skills"], "gelato"),
  item("settings", "Settings", IconOptions, "settings", "setup"),
];

export const groupOf = (view: ViewId): Group | undefined => viewMeta(view).group;

export const groupMeta = (id: Group): GroupMeta => GROUPS.find((g) => g.id === id) ?? GROUPS[0];
