import type { ComponentType } from "react";
import { IconChat, IconDev, IconGelato, IconSettings, IconTasks, IconTeam, IconWorkspaces, type IconProps } from "@/components/icons";
import type { ViewId } from "@/store";

export type Section = "chat" | "tasks" | "team" | "code" | "gelato" | "workspaces" | "settings";

export interface SectionMeta {
  id: Section;
  title: string;
  icon: ComponentType<IconProps>;
  firstView: ViewId;
  description: string;
  bottom?: true;
  toolkit?: "gelato";
}

export interface ViewMeta {
  id: ViewId;
  title: string;
  needsWorkspace: boolean;
  shortcut?: string;
  section: Section;
  description: string;
  toolkit?: "gelato";
}

export const SECTIONS: SectionMeta[] = [
  { id: "chat", title: "Claude", icon: IconChat, firstView: "chat", description: "The manager's Claude terminal" },
  { id: "tasks", title: "Tasks", icon: IconTasks, firstView: "board", description: "Board, review, plans, build and notes" },
  { id: "team", title: "Team", icon: IconTeam, firstView: "team", description: "Agents, activity, channels, memory and security" },
  { id: "code", title: "Code", icon: IconDev, firstView: "git", description: "Source control, files and GitHub" },
  { id: "gelato", title: "Gelato", icon: IconGelato, firstView: "gelato", toolkit: "gelato", description: "Gelato Connect session, dashboards, drafts and skills" },
  { id: "workspaces", title: "Workspaces", icon: IconWorkspaces, firstView: "home", description: "Open, create and switch workspaces", bottom: true },
  { id: "settings", title: "Settings", icon: IconSettings, firstView: "settings", description: "Appearance, terminal and Claude Code setup", bottom: true },
];

export const VIEWS: ViewMeta[] = [
  { id: "chat", title: "Claude", needsWorkspace: true, section: "chat", description: "The manager's Claude terminal" },
  { id: "board", title: "Board", needsWorkspace: true, shortcut: "2", section: "tasks", description: "Tasks by status" },
  { id: "review", title: "Review", needsWorkspace: true, shortcut: "3", section: "tasks", description: "Plans and code waiting for you" },
  { id: "plans", title: "Plans", needsWorkspace: true, section: "tasks", description: "Every plan Claude wrote for this workspace" },
  { id: "build", title: "Build", needsWorkspace: true, section: "tasks", description: "Workflow buttons, Autopilot and the Beads backlog" },
  { id: "notes", title: "Notepad", needsWorkspace: true, shortcut: "0", section: "tasks", description: "Your notes, thoughts and ideas for this workspace" },
  { id: "team", title: "Team", needsWorkspace: true, shortcut: "1", section: "team", description: "Manager, team agents and running subagents" },
  { id: "activity", title: "Activity", needsWorkspace: true, shortcut: "4", section: "team", description: "Everything the agents did" },
  { id: "channels", title: "Channels", needsWorkspace: true, shortcut: "5", section: "team", description: "Agent-to-agent messages" },
  { id: "memory", title: "Memory", needsWorkspace: true, shortcut: "9", section: "team", description: "Search what the team has learned" },
  { id: "security", title: "Security", needsWorkspace: true, section: "team", description: "Flagged prompt injections and blocks" },
  { id: "git", title: "Source control", needsWorkspace: true, shortcut: "6", section: "code", description: "Changes, commits and branches" },
  { id: "files", title: "Files", needsWorkspace: true, shortcut: "7", section: "code", description: "Browse and search the workspace" },
  { id: "github", title: "GitHub", needsWorkspace: true, shortcut: "8", section: "code", description: "Actions runs and repositories" },
  { id: "gelato", title: "Gelato", needsWorkspace: true, section: "gelato", toolkit: "gelato", description: "Session, drafts and asking Claude" },
  { id: "gelato-area", title: "Gelato dashboards", needsWorkspace: true, section: "gelato", toolkit: "gelato", description: "Orders, setup, inventory and quotes from the last refresh" },
  { id: "gelato-drafts", title: "Gelato drafts", needsWorkspace: true, section: "gelato", toolkit: "gelato", description: "Changes waiting for you to confirm" },
  { id: "gelato-skills", title: "Gelato skills", needsWorkspace: true, section: "gelato", toolkit: "gelato", description: "Installed Gelato skills, updates and the skill launcher" },
  { id: "home", title: "Workspaces", needsWorkspace: false, section: "workspaces", description: "Open, create and switch workspaces" },
  { id: "settings", title: "Settings", needsWorkspace: false, section: "settings", description: "Appearance, terminal and Claude Code setup" },
];

const HOME = VIEWS.find((v) => v.id === "home")!;

export const viewMeta = (id: ViewId): ViewMeta => VIEWS.find((v) => v.id === id) ?? HOME;

export const sectionOf = (view: ViewId): Section => viewMeta(view).section;

export const sectionMeta = (id: Section): SectionMeta => SECTIONS.find((s) => s.id === id) ?? SECTIONS[0];
