import type { ComponentType } from "react";
import { IconChat, IconDev, IconGitHub, IconSettings, IconTasks, IconWorkspaces, type IconProps } from "@/components/icons";
import type { ViewId } from "@/store";

export type Section = "chat" | "workspaces" | "tasks" | "dev" | "github" | "settings";

export interface SectionMeta {
  id: Section;
  title: string;
  icon: ComponentType<IconProps>;
  firstView: ViewId;
}

export interface ViewMeta {
  id: ViewId;
  title: string;
  needsWorkspace: boolean;
  shortcut?: string;
  section: Section;
  description: string;
}

export const SECTIONS: SectionMeta[] = [
  { id: "chat", title: "Claude", icon: IconChat, firstView: "chat" },
  { id: "workspaces", title: "Workspaces", icon: IconWorkspaces, firstView: "home" },
  { id: "tasks", title: "Tasks", icon: IconTasks, firstView: "board" },
  { id: "dev", title: "Dev tools", icon: IconDev, firstView: "git" },
  { id: "github", title: "GitHub", icon: IconGitHub, firstView: "github" },
  { id: "settings", title: "Settings", icon: IconSettings, firstView: "settings" },
];

export const VIEWS: ViewMeta[] = [
  { id: "chat", title: "Claude", needsWorkspace: true, section: "chat", description: "The manager's Claude terminal" },
  { id: "home", title: "Workspaces", needsWorkspace: false, section: "workspaces", description: "Open, create and switch workspaces" },
  { id: "team", title: "Team", needsWorkspace: true, shortcut: "1", section: "workspaces", description: "Manager, team agents and running subagents" },
  { id: "notes", title: "Notepad", needsWorkspace: true, shortcut: "0", section: "workspaces", description: "Your notes, thoughts and ideas for this workspace" },
  { id: "board", title: "Board", needsWorkspace: true, shortcut: "2", section: "tasks", description: "Tasks by status" },
  { id: "review", title: "Review", needsWorkspace: true, shortcut: "3", section: "tasks", description: "Plans and code waiting for you" },
  { id: "plans", title: "Plans", needsWorkspace: true, section: "tasks", description: "Every plan Claude wrote for this workspace" },
  { id: "build", title: "Build", needsWorkspace: true, section: "tasks", description: "Workflow buttons, Autopilot and the Beads backlog" },
  { id: "git", title: "Source control", needsWorkspace: true, shortcut: "6", section: "dev", description: "Changes, commits and branches" },
  { id: "files", title: "Files", needsWorkspace: true, shortcut: "7", section: "dev", description: "Browse and search the workspace" },
  { id: "activity", title: "Activity", needsWorkspace: true, shortcut: "4", section: "dev", description: "Everything the agents did" },
  { id: "channels", title: "Channels", needsWorkspace: true, shortcut: "5", section: "dev", description: "Agent-to-agent messages" },
  { id: "memory", title: "Memory", needsWorkspace: true, shortcut: "9", section: "dev", description: "Search what the team has learned" },
  { id: "security", title: "Security", needsWorkspace: true, section: "dev", description: "Flagged prompt injections and blocks" },
  { id: "github", title: "GitHub", needsWorkspace: true, shortcut: "8", section: "github", description: "Actions runs and repositories" },
  { id: "settings", title: "Settings", needsWorkspace: false, section: "settings", description: "Theme, terminal and Claude Code setup" },
];

export const viewMeta = (id: ViewId): ViewMeta => VIEWS.find((v) => v.id === id) ?? VIEWS[1];

export const sectionOf = (view: ViewId): Section => viewMeta(view).section;
