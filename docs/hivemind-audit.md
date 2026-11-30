# Hivemind audit for the Midnight Terminal Hivemind restyle

Date: 2026-11-30. Read-only audit of `main` at `1b43250`. The design system was read from the shared design-system artifact (README, tokens.json, Screens.md, Ghostty.md, Implementation.md, Claude-Code.md and the 14 component cards). It has no `ghostty/` folder and no `tokens.css`: the Ghostty theme and config are code blocks inside Ghostty.md, and `tokens.css` is generated from tokens.json. The plan treats tokens.json as the source of truth, as asked.

## 1. Stack

| Part | What is there |
| --- | --- |
| Desktop shell | Tauri 2 (`desktop/src-tauri`, crate `hivemind-desktop` 0.1.0). Plugins: dialog, opener, notification, single-instance, window-state. Windows uses WebView2 (Chromium). |
| UI | React 19.3, TypeScript 7, Vite 8, zustand 5 for state, TanStack Query 5 for server data, lucide-react for icons, marked + DOMPurify + highlight.js for markdown. |
| Tests | Vitest 5 with jsdom and Testing Library (`desktop/src/test`, 78 files, about 1,500 tests), axe-core 4.14 for accessibility. Python side: pytest via `uv run hm-dev check`. |
| Backend | `hm serve` (Python, FastAPI) on 127.0.0.1 with a bearer token. The UI talks to it over HTTP and WebSockets (`desktop/src/lib/api.ts`). Tauri itself only hosts the web view and launches the server. |
| Styling | Plain CSS files, no Tailwind, no CSS-in-JS. Global sheets in `desktop/src/styles/`, one sheet per component or view next to its `.tsx`. |

### Where colours, fonts and spacing live today

- `desktop/src/styles/tokens.css`: base tokens (`--font-ui`, `--font-mono`, a first set of radii, legacy colour names such as `--bg`, `--surface`, `--text`, `--muted`).
- `desktop/src/styles/hive-tokens.css`: the "hive" layer. Spacing `--space-2` to `--space-130` (named by pixel value), the `--sp-1` to `--sp-7` scale, type sizes `--fs-caption` to `--fs-page`, radii `--radius-1` to `--radius-20` and `--radius-pill`, shell sizes (`--rail-width: 76px`, `--sidebar-width: 236px`, `--page-pad`), and the colour set for the three Hive themes.
- `desktop/src/styles/hive.css`, `base.css`, `a11y.css`, `fonts.css`: component and element styles that read those tokens.
- `desktop/src/lib/themes/`: a theme engine. `catalog.ts` lists 39 themes (the Hive themes `night`, `dusk`, `contrast`, plus 36 OpenCode themes in `opencode/themes/*.json`, several of them light). `opencode/resolve.ts` turns a theme seed into CSS variables at runtime; `contrast.ts` (`ensureContrast`) lifts any pair below 4.5:1 (7:1 in the contrast theme).
- Fonts: IBM Plex Sans (400, 500, 600) and IBM Plex Mono (400, 500), bundled as woff2 in `desktop/src/assets/fonts/` and declared in `fonts.css`. No font loads from the network.

### Guard tests that the restyle must keep green or change on purpose

- `test/spacing.test.ts`: spacing and type in the owned sheets must use `--sp-*` and `--fs-*` tokens; `BASELINE` must stay empty. CLAUDE.md states the same rule.
- `test/themes.test.ts`, `test/contrast.test.ts`, `test/hivetokens.test.ts`: every theme maps a fixed list of variables (`--bg`, `--surface`, `--text`, `--accent`, `--ansi-*`, `--syntax-*` and more) and passes contrast.
- `test/a11y.test.tsx`: every view passes axe; the `KNOWN` ratchet stays empty.
- `test/fonts.test.tsx`, `test/xterm.test.tsx`: terminal font and xterm setup.
- CLAUDE.md rules: click targets at least 24px, no `outline: none` without a focus ring, overlays return focus, contrast from theme tokens only, every keyboard action has a click path.

## 2. App shell and screens

`desktop/src/components/Workbench.tsx` renders, top to bottom:

1. `CaptionStrip` (custom title bar: menu button under 640px, workspace switcher, search button that opens the palette, live pill, account chip, window controls).
2. `shell-body`: `Rail` (76px icon rail of sections), `Sidebar` (236px list of the pages in the current section), the main column with `ViewHost` (the page), an optional `ToolsDrawer`, the docked `TerminalPanel` (right, bottom, hidden or maximised), and `MiniComposer` (the "Ask the hive" box).
3. `NavDrawer` (narrow windows) and `CommandPalette` (Ctrl+K).

There is no router. The current page is `view` in the zustand store (`desktop/src/store.ts`); `desktop/src/views/registry.ts` maps views to sections; `ViewHost.tsx` picks the component.

| Section (rail) | Views (sidebar) | Files |
| --- | --- | --- |
| Claude | `chat` | `terminal/TerminalPanel.tsx`, `XTermView.tsx`, `ChatsDialog.tsx`, `UsageBar.tsx` |
| Tasks | `board`, `review`, `plans`, `build`, `notes` | `BoardView`, `ReviewView`, `PlansView`, `BuildView`, `NotesView` (`desktop/src/views/`) |
| Team | `team`, `activity`, `channels`, `memory`, `security` | `TeamView`, `ActivityView`, `ChannelsView`, `MemoryView`, `SecurityView` |
| Code | `git`, `files`, `github` | `GitView` + `views/scm/*`, `FilesView` + `views/files/*`, `GitHubView` |
| Gelato (when on) | `gelato`, `gelato-area`, `gelato-drafts`, `gelato-skills` | `views/gelato/*` |
| Workspaces | `home` | `HomeView` |
| Settings | `settings` | `SettingsView`, `AccountsSection` |

20 views in all. Drawers: `TaskDrawer`, `ToolsDrawer`. Dialogs: `components/Dialogs.tsx`, `namedDialogs.tsx`, `NewPullRequest.tsx`.

## 3. The terminal today

- Library: xterm.js 6 (`@xterm/xterm`) with the fit, unicode11, web-links and WebGL addons. Code: `desktop/src/terminal/XTermView.tsx`.
- Renderer: WebGL addon, falling back to xterm's DOM renderer if WebGL fails or loses its context.
- Theme: built at runtime from CSS variables (`--term-bg`, `--text`, `--ansi-*`), with hard-coded light and dark ANSI fallbacks. `minimumContrastRatio` is 4.5 (7 in the contrast theme). Cursor is a blinking bar. Scrollback is 10,000 lines.
- Input handling: Ctrl+C copies when there is a selection, Ctrl+V is left to the browser paste, app shortcuts are passed through, right-click copies or pastes, the wheel is not turned into arrow keys on the alternate screen. Shift+Enter is not handled, so it reaches Claude Code as a plain Enter.
- Links: the web-links addon opens URLs with `openExternal`. File paths are not clickable.
- PTYs: spawned by the Python server, not by Tauri. `src/hivemind/server/terms.py` `TermSession.start` uses `pywinpty` (ConPTY) on Windows and `ptyprocess` elsewhere. `TermManager` holds up to 16 sessions across workspaces, keeps a 2,000,000-character replay buffer per session, and streams each over a WebSocket (`/api/terminals/{id}/io`, JSON frames `o`, `i`, `r`, `replay`, `x`).
- How `claude` starts: `terms.manager_argv` builds `claude --model <manager model> [--mcp-config .hivemind/mcp.json] [--resume <id> | --continue] --settings <statusline json> [--remote-control]` (`src/hivemind/launch.py` `claude_args`). Before a resume, `free_background_chat` stops an idle background copy of the same chat.
- Sessions: one manager terminal per workspace, plus any number of shell and command terminals as tabs (`TerminalPanel.tsx`). Each tab is its own xterm instance; hidden tabs are `display: none`. Subagents do not get their own PTY: they run inside the manager's single `claude` process (Claude Code's Agent tool), and temporary workers are subagent definitions in `.claude/agents/`. "One PTY per agent session" in Screens.md does not match how Hivemind runs agents today; see the plan.

## 4. How Hivemind talks to Claude Code

- Plain CLI: the manager is the real interactive `claude` in a PTY. Hivemind types into it (Autopilot, "Ask the hive", Gelato station, resume) through `/api/terminals/{id}/input`.
- Hooks: `hivemind-hook` (`src/hivemind/hook.py`) is registered in `.claude/settings.local.json` by `hm init`. It records every tool call to `.hivemind/events.jsonl`, enforces policy (`policy.py`, `scan.py`, `workflow.py`), adds the routing note on UserPromptSubmit and the ambient note.
- MCP: `hm mcp` (`src/hivemind/mcpserver.py`) is a stdio MCP server with read tools and rule-checked write tools, passed to the manager with `--mcp-config` and registered with `hm connect`.
- Status line: `--settings` points Claude Code's status line at Hivemind, which writes chat state to `.hivemind/chat/`.
- No Claude Agent SDK and no API calls. CLAUDE.md forbids both, and tests enforce it.

## 5. Gap table

Status: exists (matches the layout in substance), partial (the screen or its data exists but the layout or parts differ), missing (no screen; data noted).

| Design screen | Today | Status | Notes |
| --- | --- | --- | --- |
| Sidebar (shared) | `components/shell/Rail.tsx`, `Sidebar.tsx`, `CaptionStrip.tsx`, `NavDrawer.tsx` | partial | Today: 76px rail plus 236px page list. Design: one 232px sidebar with groups Work / Code / Integrations / Setup. Nine current views have no place in the design's groups (see below). |
| Logo search button | `Rail.tsx` `.hv-rail-logo` (decorative span), search lives in `CaptionStrip` | missing | |
| Account card | `components/AccountChip.tsx` in the caption strip | partial | Data exists (`/api/accounts`, overview branch). |
| Notifications button | `ApprovalWatcher.tsx`, `Toasts.tsx`, `lib/notify` | missing | No unread store. |
| 1 Home (terminal) | `chat` view: `terminal/TerminalPanel.tsx`, `XTermView.tsx`, `UsageBar.tsx` | partial | Tabs are manager plus shells, not one per agent. No right column (approval card, agents card, plan and PR tiles), though approvals (`/ws/{}/approvals`), agents (`/ws/{}/agents`, overview) and PRs exist. Status line is Claude Code's own. |
| 2 Agents | `views/TeamView.tsx`, `TeamView.css`, `agent` forms | partial | Team agents and running subagents exist. No All/Working/Waiting/Done filter with counts, no per-agent tokens, cost or context bar (only the manager's context and cost are known, from the status line). |
| 3 Plans | `views/PlansView.tsx` | partial | Plans are markdown files (`.hivemind/plans/*.md`). Phases, step checkboxes, owners and a percentage need parsing the markdown; there is no step model. |
| 4 GitHub | `views/GitHubView.tsx`, `views/GitView.tsx`, `views/scm/*` | partial | Data is richer than the design (pulls, checks, files, commits, Actions, full source control). Layout differs. |
| 5 Settings | `views/SettingsView.tsx`, `AccountsSection.tsx` | partial | Sections today: Appearance, Accessibility, Terminal, Claude Code, Accounts, Notifications, About. Design: Permissions, Models, Integrations, Usage limits. Data for auto-approve (`/approvals/auto`), models (`/ws/{}/manager/model`, team.yaml), caps (`caps.py`) exists. Linear, Postgres and Slack integrations do not. |
| 6 Inbox | `views/ReviewView.tsx` (review items), `ApprovalWatcher.tsx`, `/ws/{}/needs`, `/ws/{}/approvals` | partial | The pieces exist in different places; no single inbox list with Waiting/All/Handled. |
| 7 Review | `views/ReviewView.tsx` code pane, `components/DiffView.tsx`, `ReviewComments.tsx` | partial | Review is per task. Per-hunk Accept/Reject has no API; adding it changes business logic. |
| 8 Workspace | `views/FilesView.tsx`, `views/files/FileTree.tsx` | partial | No conflict banner, no agent initials on files, no worktree cards in Desktop. Worktree add/remove lives in `gitops.py`; there is no route listing worktrees. |
| 9 Run & preview | none | missing | `/shells` routes (`server/shells_api.py`) list background processes with output and stop. Test running (`testrunner.py`) has no server route. No preview web view. |
| 10 History | `terminal/ChatsDialog.tsx` (past chats), `views/ActivityView.tsx` (events) | partial | No checkpoints or "Rewind to here" in Hivemind's data. |
| 11 Tasks | `views/BoardView.tsx`, `views/BuildView.tsx` (Beads) | partial | Sources are Hivemind tasks and Beads. Linear and GitHub Issues are not wired. |
| 12 Context | `views/ToolsDrawer.tsx`, `/ws/{}/context`, `/ws/{}/toolkit`, `/skills`, `views/MemoryView.tsx` | partial | CLAUDE.md editing from the UI is possible through `/files/write`, but Hivemind treats CLAUDE.md as user-only for agents; the UI would act as the user. |
| 13 Usage | `terminal/UsageBar.tsx`, `components/LimitWatcher.tsx`, `caps.py`, `budget.py`, `.hivemind/usage/` | missing | No screen. Per-day spend history and per-agent spend are not recorded in a form the UI can read today. |
| 14 Environment | none | missing | No API. Showing env values means reading `.env`, which the constraints forbid. Only a masked, opt-in design could be built, and it needs a new API. |
| 15 Notifications | Settings Notifications section, `Toasts.tsx` | partial | No notification history list, no phone or email channels. |
| 16 Search (command bar) | `components/CommandPalette.tsx`, `lib/commands.ts` | partial | Centred palette with commands, views, tasks and workspaces. No bottom dock, scope chips or numbered 1 to 6 results; files, PRs and Gelato orders are not searchable from it (file search exists at `/files/search`, PRs at `/ws/{}/github/pulls`). |
| 17 Gelato Connect | `views/gelato/GelatoOverview.tsx`, `GelatoArea.tsx`, `GelatoDrafts.tsx`, `GelatoSkills.tsx` | partial | Station data exists. Customer cards, order intake list and connection card depend on what the station reports; some fields in the design (per-customer failed counts, postbacks) may not exist. |

Current views with no screen in the design: Workspaces (`home`), Notepad (`notes`), Build (`build`), Board (`board`, overlaps Tasks), Activity (`activity`, overlaps History), Channels (`channels`), Memory (`memory`, overlaps Context), Security (`security`), Files (`files`, overlaps Workspace). The plan has to place or merge each one.

## 6. Hard-coded values to replace

Counts exclude `desktop/src/test/` and the 36 OpenCode theme JSON files.

### Colours: 428 literals on 378 lines in 12 files

| File | Lines | What they are |
| --- | --- | --- |
| `styles/hive-tokens.css` | 164 | Token definitions for the three Hive themes. Replaced by the Midnight tokens. |
| `styles/tokens.css` | 83 | Base and legacy colour definitions. |
| `lib/themes/opencode/resolve.ts` | 53 | Fallback seeds for the theme engine. |
| `terminal/XTermView.tsx` | 36 | Light and dark ANSI fallbacks and selection colours. Replaced by the Ghostty palette. |
| `styles/hive.css` | 23 | Glass and glow effects (`rgba(...)`), honey colours. |
| `lib/format.ts` | 8 | Colours computed for avatars or charts. |
| `lib/themes/catalog.ts` | 4 | Pre-paint background colours. |
| `lib/themes/contrast.ts` | 2 | Black and white for contrast lifting. |
| `components/shell/shell.css` | 2 | `#e81123` and `#fff` on the window close button hover (Windows convention). |
| `views/BoardView.css` | 1 | |
| `lib/themes/opencode/color.ts` | 1 | |
| `components/Boot.css` | 1 | Boot screen background. |

### Fonts: 5 face declarations, 2 family tokens

- `styles/fonts.css`: 5 `@font-face` blocks (IBM Plex Sans 400/500/600, IBM Plex Mono 400/500).
- `styles/tokens.css:2-3`: `--font-ui` and `--font-mono` stacks; `styles/hive-tokens.css:259` aliases `--font-sans` to `--font-ui`.
- `terminal/XTermView.tsx:120, 270-282` and `lib/platform.ts` (`TERM_FONT`, `TERM_LINE_HEIGHT`): terminal font fallbacks.
- `views/TeamView.css:196` uses `font-family: inherit` (fine).
- No serif face exists; Instrument Serif and Inter are new, JetBrains Mono replaces IBM Plex Mono.

### Radii: 15 raw values in 7 files

`styles/hive.css:64` (12px), `components/DiffView.css:81` (4px), `styles/base.css:54` (8px), `:220` (999px), `:485` (4px), `:583` (50%), `views/TaskDrawer.css:19` (0), `components/Shell.css:76` (2px), `:102` (50%), `components/ReviewComments.css:94` (4px), `views/scm/scm.css:266` (50%), `:302` (4px), `:408` (999px), `:563` (999px), `:578` (50%). The `50%` circles and the `0` reset can stay as they are; the design has no token for them. Elsewhere radii already use tokens, but the existing radius tokens (`--radius-1` to `--radius-20`, `--radius-sm` 7px and 4px, `--radius-lg` 16px and 10px) differ from the design scale.

### Token name collisions

These design names already exist with other values, so "same name" means migrating the current users first:

| Name | Today | Design | Uses today |
| --- | --- | --- | --- |
| `--space-6` | 6px | 24px | 64 |
| `--space-10` | 10px | 40px | 67 |
| `--space-2` | 2px | 8px | 2 |
| `--space-4` | 4px | 16px | 0 |
| `--radius-sm` | 4px and 7px (two definitions) | 12px | 4 |
| `--radius-lg` | 10px and 16px | 18px | 16 |
| `--ink`, `--ink-soft`, `--ink-muted`, `--ink-faint` | theme-dependent | fixed greys | 33, 26, 51, 16 |
| `--accent`, `--accent-ink`, `--accent-soft` | theme-dependent honey | `#facc15` family | 38, 4, 17 |
| `--danger`, `--danger-soft` | theme-dependent | fixed reds | 42, 7 |
| `--line` | theme-dependent | rgba white 7% | 16 |
| `--font-mono`, `--font-sans` | IBM Plex stacks | JetBrains Mono, Inter | 20, 0 |
| `--sidebar-width` | 236px | 232px | 0 |
| `--radius-pill` | 999px | 999px (same) | 0 |

## 7. Conflicts between the design system and the repo's rules

These need a decision in the plan:

1. Themes. The design is dark-only with one theme. Hivemind ships 39 themes, light ones included, and a high-contrast theme that the accessibility work relies on. Dropping them removes a user-facing feature.
2. Contrast. `ink-faint` (#6e7075, 3.8:1) fails 4.5:1. The repo's theme tests and `ensureContrast` reject it for text. The design allows it only for hints.
3. Fonts from Google Fonts. The design loads fonts from `fonts.googleapis.com`. Hivemind's own code must not open non-localhost connections (CLAUDE.md), so the three families must ship as local woff2 files, like IBM Plex today.
4. Token rule in CLAUDE.md. The repo requires `--sp-*` and `--fs-*`; the design names spacing `--space-1..10` and type styles by role. Changing CLAUDE.md is a user-only action.
5. Hit targets. The design asks for 44px on frequent targets and allows 30px pills; the repo's floor is 24px. No conflict, just a higher bar.
6. One PTY per agent. Agents in Hivemind are subagents inside one `claude` process, so per-agent terminal tabs would show the same PTY. Giving each agent its own PTY changes how Hivemind runs agents (business logic).
7. Screens without data (Environment, Usage history, Run & preview tests, Linear and other integrations, per-hunk accept). Building them needs new APIs or data models, which the constraints rule out, so they become TODO screens.
8. Glass and honey. The current look (glass panels, honeycomb background, glow) goes against the design's "no gradients, glows or drop shadows".
