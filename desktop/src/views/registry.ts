import {
  Activity,
  Bot,
  Brain,
  FolderTree,
  GitBranch,
  GitPullRequest,
  Hammer,
  Hexagon,
  KanbanSquare,
  type LucideIcon,
  MessagesSquare,
  NotebookPen,
  ScrollText,
  Settings,
  ShieldAlert,
  SquareCheckBig,
} from "lucide-react";
import type { ViewId } from "@/store";

export interface ViewMeta {
  id: ViewId;
  title: string;
  icon: LucideIcon;
  needsWorkspace: boolean;
  shortcut?: string;
  group: "main" | "dev" | "bottom";
  description: string;
}

export const VIEWS: ViewMeta[] = [
  { id: "home", title: "Workspaces", icon: Hexagon, needsWorkspace: false, group: "main", description: "Open, create and switch workspaces" },
  { id: "team", title: "Team", icon: Bot, needsWorkspace: true, shortcut: "1", group: "main", description: "Manager, team agents and running subagents" },
  { id: "board", title: "Board", icon: KanbanSquare, needsWorkspace: true, shortcut: "2", group: "main", description: "Tasks by status" },
  { id: "build", title: "Build", icon: Hammer, needsWorkspace: true, group: "main", description: "Workflow buttons, Autopilot and the Beads backlog" },
  { id: "review", title: "Review", icon: SquareCheckBig, needsWorkspace: true, shortcut: "3", group: "main", description: "Plans and code waiting for you" },
  { id: "plans", title: "Plans", icon: ScrollText, needsWorkspace: true, group: "main", description: "Every plan Claude wrote for this workspace" },
  { id: "activity", title: "Activity", icon: Activity, needsWorkspace: true, shortcut: "4", group: "main", description: "Everything the agents did" },
  { id: "channels", title: "Channels", icon: MessagesSquare, needsWorkspace: true, shortcut: "5", group: "main", description: "Agent-to-agent messages" },
  { id: "notes", title: "Notepad", icon: NotebookPen, needsWorkspace: true, shortcut: "0", group: "main", description: "Your notes, thoughts and ideas for this workspace" },
  { id: "git", title: "Source control", icon: GitBranch, needsWorkspace: true, shortcut: "6", group: "dev", description: "Changes, commits and branches" },
  { id: "files", title: "Files", icon: FolderTree, needsWorkspace: true, shortcut: "7", group: "dev", description: "Browse and search the workspace" },
  { id: "github", title: "GitHub", icon: GitPullRequest, needsWorkspace: true, shortcut: "8", group: "dev", description: "Actions runs and repositories" },
  { id: "memory", title: "Memory", icon: Brain, needsWorkspace: true, shortcut: "9", group: "dev", description: "Search what the team has learned" },
  { id: "security", title: "Security", icon: ShieldAlert, needsWorkspace: true, group: "dev", description: "Flagged prompt injections and blocks" },
  { id: "settings", title: "Settings", icon: Settings, needsWorkspace: false, group: "bottom", description: "Theme, terminal and Claude Code setup" },
];

export const viewMeta = (id: ViewId): ViewMeta => VIEWS.find((v) => v.id === id) ?? VIEWS[0];
