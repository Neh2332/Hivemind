import { accountLabel, addAccount, switchAccount } from "@/lib/accounts";
import { api, ws } from "@/lib/api";
import { emit } from "@/lib/bus";
import { confirm, useDialogs } from "@/lib/dialogs";
import { goToView } from "@/lib/focus";
import { gelatoOnNow, refreshAll, useGelatoUi } from "@/lib/gelato";
import { fetchNow, pullNow, pushNow, type SyncState } from "@/lib/gitsync";
import { isHiveTheme, listThemes } from "@/lib/themes/catalog";
import { cyclePane } from "@/lib/panes";
import { keysFor, queryClient } from "@/lib/queries";
import { type Pull, gitBase, ghBase, useScmNav } from "@/lib/scm";
import { errorText, run, toast } from "@/lib/toast";
import { bmadReady, toggleAutopilot } from "@/lib/toolkit";
import { checkAndUpdate, restartToUpdate } from "@/lib/update";
import type { AccountsSnapshot, AppUpdate } from "@/lib/types";
import { askPlanFeature, buildNext, seniorReview, sendPrompt, shipPr } from "@/lib/workflows";
import { useApp } from "@/store";
import { SECTIONS, VIEWS, viewMeta } from "@/views/registry";
import { toggleWatcher } from "@/views/team/watcher";

export interface Command {
  id: string;
  title: string;
  group: string;
  keys?: string;
  needsWorkspace?: boolean;
  run: () => void | Promise<void>;
}

async function viewCurrentPr(slug: string): Promise<void> {
  try {
    const s = await api().get<SyncState>(`${gitBase(slug)}/sync`);
    if (!s.branch) {
      toast("info", "You're not on a branch", "Create a branch first, then open a pull request.");
      return;
    }
    const q = new URLSearchParams({ state: "open", head: s.branch });
    const r = await api().get<{ pulls: Pull[]; error: string }>(`${ghBase(slug)}/pulls?${q}`);
    if (r.error) {
      toast("error", "Couldn't look up pull requests", r.error);
      return;
    }
    if (r.pulls.length) {
      useScmNav.getState().openPr(r.pulls[0].number);
      return;
    }
    const head = s.branch;
    toast("info", `No open pull request for ${head}`, undefined, undefined, { label: "Create pull request", run: () => useDialogs.getState().openNewPr({ head }) });
  } catch (e) {
    toast("error", "Couldn't look up pull requests", errorText(e));
  }
}

export function buildCommands(): Command[] {
  const app = useApp.getState();
  const dialogs = useDialogs.getState();
  const slug = app.slug;
  const accounts = queryClient.getQueryData<AccountsSnapshot>(["accounts"]);
  const cmds: Command[] = [];
  const gelatoOn = gelatoOnNow(slug);

  for (const s of SECTIONS.filter((x) => x.toolkit !== "gelato" || gelatoOn)) {
    const first = viewMeta(s.firstView);
    cmds.push({
      id: `section.${s.id}`,
      title: `Go to ${s.title}`,
      group: "Navigate",
      keys: first.shortcut ? `Ctrl+${first.shortcut}` : undefined,
      needsWorkspace: first.needsWorkspace,
      run: () => goToView(s.firstView),
    });
  }
  for (const v of VIEWS) {
    if (v.toolkit === "gelato" && !gelatoOn) continue;
    if (SECTIONS.some((s) => s.firstView === v.id && s.title === v.title)) continue;
    cmds.push({
      id: `view.${v.id}`,
      title: `Go to ${v.title}`,
      group: "Navigate",
      keys: v.shortcut ? `Ctrl+${v.shortcut}` : undefined,
      needsWorkspace: v.needsWorkspace,
      run: () => goToView(v.id),
    });
  }

  const shade = (theme: "dark" | "light" | "system") => {
    app.setTheme(theme);
    if (isHiveTheme(useApp.getState().themeId)) toast("info", "Shade applies to the Classic theme", "Pick Classic in Settings, Appearance to use it.");
  };

  cmds.push(
    { id: "ws.switch", title: "Switch workspace…", group: "Workspace", keys: "Ctrl+O", run: () => app.setPalette("workspaces") },
    { id: "ws.new", title: "New workspace…", group: "Workspace", run: () => dialogs.openNamed("new-workspace") },
    { id: "task.goto", title: "Go to task…", group: "Tasks", keys: "Ctrl+P", needsWorkspace: true, run: () => app.setPalette("tasks") },
    { id: "note.quick", title: "Quick note to Inbox…", group: "Notepad", keys: "Ctrl+Alt+N", needsWorkspace: true, run: () => dialogs.openNamed("quick-note") },
    { id: "note.open", title: "Open Notepad", group: "Notepad", keys: "Ctrl+0", needsWorkspace: true, run: () => goToView("notes") },
    { id: "task.new", title: "New task…", group: "Tasks", keys: "Ctrl+Shift+N", needsWorkspace: true, run: () => dialogs.openNamed("new-task") },
    { id: "pr.new", title: "New pull request…", group: "Source control", needsWorkspace: true, run: () => dialogs.openNewPr({}) },
    { id: "scm.push", title: "Push current branch", group: "Source control", needsWorkspace: true, run: () => void (slug && pushNow(slug)) },
    { id: "scm.pull", title: "Pull current branch", group: "Source control", needsWorkspace: true, run: () => void (slug && pullNow(slug)) },
    { id: "scm.fetch", title: "Fetch from remotes", group: "Source control", needsWorkspace: true, run: () => void (slug && fetchNow(slug)) },
    {
      id: "pr.current",
      title: "View pull request for this branch",
      group: "Source control",
      needsWorkspace: true,
      run: async () => {
        if (slug) await viewCurrentPr(slug);
      },
    },
    { id: "scm.open", title: "Open source control", group: "Source control", keys: "Ctrl+6", needsWorkspace: true, run: () => goToView("git") },
    { id: "gh.link", title: "Link GitHub account", group: "Source control", needsWorkspace: true, run: () => app.setView("github") },
    { id: "claude.focus", title: "Focus Claude", group: "Claude", keys: "Ctrl+`", needsWorkspace: true, run: () => emit("terminal:focus") },
    { id: "claude.restart", title: "Restart Claude (resume last chat)", group: "Claude", needsWorkspace: true, run: () => emit("terminal:restart", { fresh: false }) },
    { id: "claude.chats", title: "Past Claude chats…", group: "Claude", keys: "Ctrl+Shift+H", needsWorkspace: true, run: () => emit("terminal:chats") },
    { id: "claude.new", title: "New Claude chat", group: "Claude", needsWorkspace: true, run: () => emit("terminal:restart", { fresh: true }) },
    {
      id: "claude.remote",
      title: app.remoteControl ? "Turn off Remote Control (phone) for new chats" : "Turn on Remote Control (phone) for new chats",
      group: "Claude",
      run: () => app.setRemoteControl(!app.remoteControl),
    },
    { id: "claude.connect", title: "Connect Claude Code to Hivemind (MCP)…", group: "Claude", run: () => dialogs.openNamed("connect-claude") },
    ...(accounts?.accounts ?? [])
      .filter((a) => a.name !== accounts?.active)
      .map((a) => ({
        id: `account.switch.${a.name}`,
        title: `Claude account: switch to ${accountLabel(a)}`,
        group: "Claude",
        run: () => void switchAccount(a.name, slug),
      })),
    { id: "account.add", title: "Claude account: add…", group: "Claude", run: () => void addAccount(slug) },
    { id: "account.manage", title: "Claude account: manage", group: "Claude", run: () => app.setView("settings") },
    { id: "term.shell", title: "New shell terminal", group: "Terminal", keys: "Ctrl+Shift+`", needsWorkspace: true, run: () => emit("terminal:new-shell") },
    { id: "panel.toggle", title: "Toggle Claude panel", group: "Layout", keys: "Ctrl+J", run: () => app.setPanelMode(app.panelMode === "hidden" ? "right" : "hidden") },
    { id: "panel.right", title: "Claude panel on the right", group: "Layout", run: () => app.setPanelMode("right") },
    { id: "panel.bottom", title: "Claude panel at the bottom", group: "Layout", run: () => app.setPanelMode("bottom") },
    { id: "panel.max", title: "Open the Claude section", group: "Layout", keys: "Ctrl+Shift+M", needsWorkspace: true, run: () => app.setPanelMode("max") },
    { id: "panel.reset", title: "Reset list and detail panel sizes", group: "Layout", run: () => app.resetWidths() },
    {
      id: "chime.toggle",
      title: app.approvalChime ? "Turn off the approval chime" : "Turn on the approval chime",
      group: "Appearance",
      run: () => app.setApprovalChime(!app.approvalChime),
    },
    {
      id: "finish-chime.toggle",
      title: app.finishChime ? "Turn off the prompt finished chime" : "Turn on the prompt finished chime",
      group: "Appearance",
      run: () => app.setFinishChime(!app.finishChime),
    },
    {
      id: "tips.toggle",
      title: app.overflowTips ? "Turn off tooltips on cut-off text" : "Turn on tooltips on cut-off text",
      group: "Appearance",
      run: () => app.setOverflowTips(!app.overflowTips),
    },
    { id: "theme.dark", title: "Shade: dark", group: "Appearance", run: () => shade("dark") },
    { id: "theme.light", title: "Shade: light", group: "Appearance", run: () => shade("light") },
    { id: "theme.system", title: "Shade: follow system", group: "Appearance", run: () => shade("system") },
    ...listThemes().map((t) => ({
      id: `theme.id.${t.id}`,
      title: `Theme: ${t.name}`,
      group: "Appearance",
      run: () => app.setThemeId(t.id),
    })),
    { id: "diff.split", title: "Diffs: side by side", group: "Appearance", run: () => app.setDiffStyle("split") },
    { id: "diff.unified", title: "Diffs: unified", group: "Appearance", run: () => app.setDiffStyle("unified") },
    { id: "zoom.in", title: "Zoom in", group: "Appearance", keys: "Ctrl+=", run: () => useApp.getState().setZoom(useApp.getState().zoom + 0.1) },
    { id: "zoom.out", title: "Zoom out", group: "Appearance", keys: "Ctrl+-", run: () => useApp.getState().setZoom(useApp.getState().zoom - 0.1) },
    { id: "zoom.reset", title: "Reset zoom (100%)", group: "Appearance", run: () => useApp.getState().setZoom(1) },
    {
      id: "a11y.screenReader",
      title: `Terminal screen reader mode: ${app.screenReader ? "turn off" : "turn on"}`,
      group: "Appearance",
      run: () => useApp.getState().setScreenReader(!useApp.getState().screenReader),
    },
    { id: "motion.system", title: "Motion: follow system", group: "Appearance", run: () => app.setMotion("system") },
    { id: "motion.reduce", title: "Motion: reduce", group: "Appearance", run: () => app.setMotion("reduce") },
    { id: "motion.full", title: "Motion: full", group: "Appearance", run: () => app.setMotion("full") },
    { id: "glass.on", title: "Glass effects: on", group: "Appearance", run: () => app.setGlass(true) },
    { id: "glass.off", title: "Glass effects: off", group: "Appearance", run: () => app.setGlass(false) },
    { id: "pane.next", title: "Move to the next pane", group: "Layout", keys: "F6", run: () => void requestAnimationFrame(() => cyclePane(1)) },
    { id: "pane.prev", title: "Move to the previous pane", group: "Layout", keys: "Shift+F6", run: () => void requestAnimationFrame(() => cyclePane(-1)) },
    { id: "help.keys", title: "Keyboard shortcuts", group: "Help", keys: "Ctrl+/", run: () => dialogs.openNamed("shortcuts") },
    {
      id: "run.stop",
      title: "Stop the manager's current run",
      group: "Run",
      needsWorkspace: true,
      run: async () => {
        if (!slug) return;
        const ok = await confirm({
          title: "Stop the manager's current run?",
          body: "Every further tool call in this run is blocked, and Claude is told to stop. It clears when you type to Claude again.",
          confirmLabel: "Stop run",
          tone: "danger",
        });
        if (ok) await run(() => api().post(`${ws(slug)}/control/stop-run`), { invalidate: keysFor(slug, "overview", "agents") });
      },
    },
    {
      id: "run.pause",
      title: "Pause or resume this workspace",
      group: "Run",
      needsWorkspace: true,
      run: async () => {
        if (!slug) return;
        const ov = await api().get<{ paused: boolean }>(`${ws(slug)}/overview`);
        await run(() => api().post(`${ws(slug)}/control/pause`, { paused: !ov.paused }), { invalidate: keysFor(slug, "overview", "agents") });
      },
    },
    { id: "build.plan", title: "Plan feature (BMAD)…", group: "Build", needsWorkspace: true, run: () => askPlanFeature(bmadReady(slug)) },
    { id: "build.next", title: "Build next task", group: "Build", needsWorkspace: true, run: () => sendPrompt(buildNext()) },
    { id: "build.review", title: "Senior PR review", group: "Build", needsWorkspace: true, run: () => sendPrompt(seniorReview()) },
    { id: "build.ship", title: "Ship PR", group: "Build", needsWorkspace: true, run: () => sendPrompt(shipPr()) },
    {
      id: "build.autopilot",
      title: "Turn Autopilot on or off",
      group: "Build",
      needsWorkspace: true,
      run: async () => {
        if (slug) await toggleAutopilot(slug);
      },
    },
    { id: "build.tools", title: "Open tools", group: "Build", needsWorkspace: true, run: () => app.setToolsOpen(true) },
    { id: "app.reload", title: "Reload window", group: "App", run: () => window.location.reload() },
    {
      id: "app.update",
      title: "Update Hivemind",
      group: "App",
      run: async () => {
        const state = await api().get<AppUpdate>("/api/app/update").catch(() => null);
        await checkAndUpdate(state);
      },
    },
    {
      id: "app.restart-update",
      title: "Restart to install the update",
      group: "App",
      run: async () => {
        const state = await api().get<AppUpdate>("/api/app/update").catch(() => null);
        if (state?.phase === "built") await restartToUpdate(state);
        else toast("info", "No update is ready to install", "Use Update Hivemind to build one first.");
      },
    },
    { id: "shells.open", title: "Show running shells", group: "Claude", needsWorkspace: true, run: () => app.setView("team") },
    {
      id: "watch.toggle",
      title: "Turn the watcher on or off",
      group: "Claude",
      needsWorkspace: true,
      run: async () => {
        if (slug) await toggleWatcher(slug);
      },
    },
  );
  if (gelatoOn)
    cmds.push(
      { id: "gelato.refresh", title: "Gelato: Refresh all dashboards", group: "Gelato", needsWorkspace: true, run: () => void (slug && refreshAll(slug)) },
      { id: "gelato.ask", title: "Gelato: Ask Claude…", group: "Gelato", needsWorkspace: true, run: () => useGelatoUi.getState().openAsk({ text: "" }) },
    );
  return cmds.filter((c) => !c.needsWorkspace || slug);
}

export function score(query: string, text: string): number {
  const q = query.toLowerCase().trim();
  if (!q) return 1;
  const t = text.toLowerCase();
  const at = t.indexOf(q);
  if (at >= 0) return 100 - at + (at === 0 || t[at - 1] === " " ? 20 : 0);
  let i = 0;
  let gaps = 0;
  for (const ch of t) {
    if (ch === q[i]) i++;
    else if (i > 0) gaps++;
    if (i === q.length) return Math.max(1, 50 - gaps);
  }
  return 0;
}
