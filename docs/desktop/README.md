# Hivemind Desktop: developer guide

Hivemind Desktop is a Tauri window around a React UI. All Hivemind logic stays in Python and is served by `hm serve` on 127.0.0.1. Read [PLAN.md](PLAN.md) for the architecture and the security rules.

## Run it

```
uv sync
cd desktop
pnpm install
pnpm tauri dev
```

`pnpm tauri dev` starts Vite on 127.0.0.1:1420, builds the Rust shell, and the shell starts `uv run --project <repo> hm serve --token-stdin --dev`. Edits to `desktop/src` reload in place. Edits to `src/hivemind/server` need the window restarted (close it and run `pnpm tauri dev` again).

Open a workspace and a view at start:

```
hm desktop                      # the workspace in this folder
hm desktop C:\code\app --view git
HIVEMIND_OPEN="demo-app#board" pnpm tauri dev
```

A second launch while the app is open focuses the running window and switches it to that workspace.

UI only, in a browser: run `uv run hm serve --dev` (prints a link with a token), then `pnpm dev` in `desktop/` and open the printed link.

## Build the app

```
cd desktop
pnpm tauri build
```

The installer lands in `desktop/src-tauri/target/release/bundle/nsis/`. It installs for the current user only. The app finds its server in this order: `HIVEMIND_HM`, `hm` on PATH, then `uv run` in the Hivemind folder it was built from.

### Updating the installed app

After you change the desktop code, rebuild and reinstall over the current version with one command from the repo folder:

```
uv run hm-dev desktop-update
```

It builds, closes Hivemind Desktop if it's open, runs the new installer silently and starts the app again. While it builds, the running app keeps going: Windows lets a running exe be renamed, so the script moves `hivemind-desktop.exe` aside to `hivemind-desktop.<time>.old` and the app closes only for the install. A failed build puts the old exe back, and a finished install deletes the `.old` files. The download button in the title bar, left of the bell, runs the same command in steps for you (see Update button below).

The flags pick the steps:

| Command | Mode | What it does |
|---|---|---|
| `uv run hm-dev desktop-update` | `full` | Builds, closes the app, installs, reopens. |
| `--build-only` | `build` | Builds and stops. The running app is not touched. |
| `--no-build` | `install` | Closes the app, installs the last build, reopens. |
| `--restart-only` | `restart` | Closes and reopens the app. No build, no installer. |
| `--no-launch` | any | Doesn't open the app afterwards. |

If the running exe can't be moved aside, `--build-only` stops with "Hivemind Desktop is using its program file." instead of closing the app. Restart Hivemind or close it, then build again. The other modes close the app themselves.

Only one update runs at a time, whether it comes from the button or from a shell. A second run prints `Another Hivemind update is running (process <pid>).` and exits with code 3. Your data is not in the app folder, so updates never touch it: workspace data (notes, tasks, memory) is in each project's `.hivemind/`, the workspace list in `~/.hivemind/`, Claude chats in `~/.claude/projects/`, and window settings in `%LOCALAPPDATA%\dev.hivemind.desktop\`. Keep the app identifier `dev.hivemind.desktop` in `tauri.conf.json` unchanged, or the window settings start fresh.

Changes to the Python side (`src/hivemind/`) don't need a rebuild: the app runs the `hm` installed editable from this repo, so they apply the next time the app starts.

### Updating the installed `hm`

The `hm` on PATH is a uv tool installed editable from this repo, and every open Claude session runs `hm mcp` from it. Don't run `uv tool install --force` while Claude is open: Windows locks the tool's python.exe, uv deletes the packages first, and the hooks stop working. Update it in place instead:

```
uv pip install --python "%APPDATA%\uv\tools\hivemind\Scripts\python.exe" -e .
```

## Layout

```
desktop/
  src/
    App.tsx              boot: connect to hm serve, then the workbench
    components/          shell pieces (components/shell/: caption strip, sidebar, nav drawer), overlays, controls, diff view
    ui/                  Midnight parts: CommandBar (the search bar on Ctrl+K), Button, Card, StatusPill, SegmentedControl, SegmentedTabs
    chat/                the manager chat: socket, store, ChatView, timeline (the manager runs only here)
    terminal/            TerminalPanel (the chat panel with the shell drawer under it); xterm.js is for the user's shells only
    views/               one file per view; views/scm/ holds source control and GitHub parts, views/gelato/ the Gelato station
    lib/                 api client, live stream, react-query hooks, commands, shortcuts, toasts, roving focus, overlay stack
    styles/              midnight.css (every Midnight token plus a separate app block), fonts.css, base.css, hive.css, a11y.css
    test/                vitest render tests, the axe harness (a11y.ts) and API fixtures
  src-tauri/             Rust shell: starts hm serve, window, single instance, notifications
src/hivemind/server/
  app.py                 FastAPI app: token, Host and Origin checks, CORS, routers
  api.py                 workspaces, overview, tasks, approvals, security, memory, run control
  terms.py, terms_api.py PTY sessions (claude, shells, gh sign-in) over WebSocket
  hub.py                 /api/stream: file watching, change topics, approval heartbeat
  dev_api.py             diffs, git status and commits, files, search, Actions runs
  scm_api.py             branches, history, compare, stashes, tags, remotes, GitHub account and pull requests
  claude_api.py          Claude Code CLI and MCP connection status
  toolkit_api.py         tool status, install, on/off, Beads routes, selection context
  autopilot_api.py       Autopilot start, stop, reset and the loop driver
  reviews_api.py         review comment routes for the Review view
  gelato_api.py          Gelato station routes: station, areas, drafts, skills, refresh, ask, session, confirm
src/hivemind/actions.py  user actions shared by the TUI and the server (move, approve, request changes, stop)
src/hivemind/desktop.py  `hm desktop`
```

## Resizable panels and cut-off text

`components/SplitView.tsx` wraps a list and its details in a draggable divider. Give each one an `id`; the width is saved in the `widths` part of the `hivemind.app` store. Arrow keys move the divider, Home or a double-click resets it, and Settings or the palette resets all of them.

`components/OverflowTip.tsx` is mounted once in the workbench. It shows the full text next to the pointer for any element that is clipped with `text-overflow: ellipsis` or a line clamp, and it takes over that element's `title` while the tip is up. Settings can turn it off.

## Sounds and toasts

The desktop app plays `assets/ApprovalSoundeffect.mp3` when an approval needs you and `assets/PromptFinishedSoundeffect.mp3` when Claude finishes answering (the Stop event). Both can be turned off in Settings, each has a Test button, and the palette has toggles. The browser only plays audio after the first click or key press in the window. Toasts, including "Approved", appear at the bottom left so they stay off the terminal.

## Design and fonts

Midnight is the only design. `index.html` and `dev/preview.tsx` set `data-design="midnight"` on `<html>`, and `lib/themes/catalog.ts` is a one-function file: `applyDesign(contrast)` sets `data-design` and, when Settings, Appearance, Higher contrast is on, `data-contrast="more"`. There is no theme picker, no light theme, no OpenCode palette and no theme cache. The old `themeId` setting is dropped by the store migration to version 4 (`contrast` becomes true when it was the contrast theme), and the old `glass` setting is dropped by the migration to version 5.

- `styles/midnight.css` holds every token from `design-system/midnight-terminal-hivemind/tokens.json` under `:root[data-design="midnight"]` with the same name and value, and `src/test/midnight-tokens.test.ts` fails on any difference. A second block under the same selector holds the values the app needs that the design does not define: layout widths, line heights, durations, easings, blur sizes, z-index steps, `--shade`, `--fade`, `--scrim-filter`, `--fail-line`, `--line-control` and the terminal palette (`--term-bg`, `--term-fg`, `--term-cursor`, `--term-cursor-text`, `--term-selection`, `--ansi-0` to `--ansi-15`, copied from `design-system/midnight-terminal-hivemind/ghostty/midnight-terminal-hivemind`).
- Higher contrast overrides `--ink-faint` and `--ink-muted` with `--ink-soft`, swaps `--edge` for `--line-strong` and sets `--line-control` to `--ink-faint`.
- The terminal reads its colours from those variables. `terminal/XTermView.tsx` builds the xterm theme from `--term-*` and `--ansi-*` and rebuilds it when `data-contrast` or the style on `<html>` changes. `components/DiffView.css` uses `--accent-pale`, `--danger-ink`, `--fill-ghost` and `--danger-soft`.
- `src/test/contrast.test.ts` checks every text token the CSS and TSX use against the Midnight grounds at 4.5:1, in normal and higher contrast mode. `--ink-faint` is exempt only outside higher contrast.

Fonts: Inter (400, 500, 600), Instrument Serif (400) and JetBrains Mono (400) come from the `@fontsource` packages, imported in `styles/fonts.css`, so the woff2 files are bundled and nothing loads from the network. The licence notice is under Third-party notices in Settings. Settings has Interface font and Code font text inputs, each with a Default button. They are saved as `uiFont` and `codeFont` (at most 200 characters) and `useTheme()` sets `--font-sans` and `--font-mono` on `<html>`, or removes them when the input is empty. The code font also reaches diffs and the terminal, which re-reads `--font-mono` when the style on `<html>` changes. Any font name works as long as it is installed on the computer; an unknown name falls back through the list you typed.

Reduced motion: `styles/a11y.css`, `base.css` and `hive.css` have `prefers-reduced-motion: reduce` blocks that cut animation and transition durations to 0.01 ms, stop animations after one iteration and turn off smooth scrolling. Settings, Appearance, Motion picks Follow system (the operating system setting; on Windows, Settings, Accessibility, Visual effects, Animation effects), Reduce or Full. Every rule is guarded with `:root:not([data-motion="full"])` and repeated under `:root[data-motion="reduce"]`, so Full wins over the OS and Reduce works without it.

## Shells on the Team view

Every command Claude starts in the background (Bash or PowerShell with `run_in_background`, or a foreground command that timed out and moved to the background) shows up in the left list of the Team view under Shells. Click one to see its command, folder, processes and live output on the right. Stop ends the shell and every process it started, after a confirm. Remove takes an ended shell off the list, and the eraser button clears every ended one. Right-click a shell for Open, Copy command, Stop and Remove from list. Team overview at the top of the list shows the agents as before.

How it works:

- The PostToolUse hook reads `tool_response.backgroundTaskId` and writes `.hivemind/shells/<id>.json` with the command, Claude's description, a kind (Metro bundler, Emulator, Database, Worker, Dev server, API server, Tests and so on, from `shells.classify`), the session, the agent and the start time. The title is Claude's description of the command, then the kind, then the start of the command.
- When Claude stops a shell with TaskStop, the hook marks it stopped by Claude.
- Output is read from Claude Code's task file, `<temp>/claude/<project>/<session>/tasks/<id>.output`. The panel loads the last 64 KB, then asks for new bytes from its offset every 1.5 seconds while the shell runs. ANSI color codes are removed and carriage-return progress lines collapse to their last state.
- A shell is running while some process other than Claude still holds its output file open. On Windows Hivemind asks the Restart Manager (`RmGetList`) which processes hold the file, with their start times. On Linux it scans `/proc/*/fd`, and on macOS it uses `lsof`. Only processes that started at most 10 seconds before the shell count, which leaves out `claude.exe` and guards against a reused process id.
- Stop runs `taskkill /T /F` on those processes (SIGTERM, then SIGKILL, elsewhere) and marks the shell stopped by you. Claude sees the command end.
- The API is `GET shells`, `GET shells/{id}`, `GET shells/{id}/output?offset=`, `POST shells/{id}/stop`, `DELETE shells/{id}` and `POST shells/clear` under `/api/ws/{slug}/`. Changes to `.hivemind/shells/` reach the UI on the `shells` topic, and the list also refreshes every 3 seconds.

## Watcher switch on the Team view

The Team view header has the watcher switch, a button with `role="switch"` that reads "● Watcher on" or "○ Watcher off" (helpers in `views/team/watcher.ts`). Clicking it turns the watcher on at once, or asks "Turn the watcher off?" first. The palette command "Turn the watcher on or off" does the same. The switch exists only in Hivemind Desktop: the `hm` CLI has no command for it, and agents can't reach the server because its token never enters their shells. `HIVEMIND_NO_WATCH=1` in the server's environment keeps the watcher off whatever the switch says.

The API, under `/api/ws/{slug}/` with the bearer token (`src/hivemind/server/watch_api.py`):

| Route | Does |
|---|---|
| `GET watch/notes?agent=&limit=` | `limit` 1 to 500, default 100. Returns `enabled`, `pending` (a count) and `notes`, newest first. Each note has `id`, `ts`, `status`, `target`, `rule`, `source`, `task` and `text`. |
| `POST watch/enabled` | Body `{enabled}`, a strict boolean (422 otherwise). Writes `.hivemind/watch/config.json` and returns `ok`, `enabled` and `message`. With `HIVEMIND_NO_WATCH=1` set for the server, `enabled` stays false and the message says why. |

Changes under `.hivemind/watch/` reach the UI on the `watch` topic (key `watch`). The hub ignores claim files (`.claimed-*`), lock files and everything in `.hivemind/watch/state/`, which change on every tool call. The switch reads its state from `GET watch/notes?limit=1` and refetches the `watch` key after a change.

## Build view and the Tools drawer

The Build view (activity bar, group main, after the Board) is the engineering toolkit's page. The design and file formats are in the "Engineering toolkit" section of `PLAN.md`. The code is `views/BuildView.tsx`, `views/ToolsDrawer.tsx`, `lib/toolkit.ts` (types, hooks, actions and the word and symbol tables) and `lib/workflows.ts` (the prompt texts).

Build view, top to bottom:

- Workflows: Plan feature (BMAD) (asks for a feature description first, and notes under the buttons that Claude plays the roles itself when the BMAD row is not ready), Build next task, Senior PR review and Ship PR. Each button emits `terminal:send` with `submit: true`, which sends the prompt to the manager chat (`POST chat/send`, with `mode: "queue"` while a turn runs). The same four are palette commands in the Build group, with Turn Autopilot on or off and Open tools.
- Autopilot: a state word and a breaker word (each with a symbol), Loops `n / max`, Prompts this hour `n / max`, the last status line Claude printed, the last reason (why it waited or stopped), and a Turn on or Turn off button. Turn on is disabled with "Autopilot needs Beads" when Beads is off or not installed. While Autopilot is off, two number fields set the loop limit (1 to 200) and the prompts per hour (1 to 120). Reset shows only when the breaker is not closed. It talks to `GET autopilot` (refetched every 3 seconds while running or waiting, else every 30) and the start, stop and reset routes.
- Beads backlog: tabs Ready, In progress, Blocked and All with counts, "closed N of M", and a New task button (the `new-bead` dialog: title, type, priority 0 to 4, description, blocked-by ids). Each row shows the id, title, `P1`-style priority, type and status word, with Build this (sends the one-issue prompt) and Close (asks for a reason). Selecting a row posts `POST context` with kind `issue`, so the next message carries it. Without Beads the panel shows an empty state with an Open tools button. The list refetches every 5 seconds while the view is open and on the `events` topic.

The Tools drawer ("Environment and tools") opens from the Build view's Tools button, the status bar chip or the palette, and closes with Esc. It reuses the task drawer's styles. Each tool is a row with its label, a state word and symbol (ready, missing, needs sign-in, off), its version, what it does and a detail line. The buttons depend on the row:

- Install, for a missing tool that has an installer. It posts to `toolkit/install/{tool}` and the new terminal opens in a tab (`terminal:attach`). A 409 means there is no installer for this tool on this computer.
- Sign in, for `gh` when it is found but not signed in. It reuses the GitHub sign-in terminal.
- Get Claude Code, which opens the setup page when `claude` is missing.
- On and Off, for Serena, Context7, Playwright, Beads and BMAD. It patches `toolkit`, and the server provisions again.

The footer has Re-check (posts `toolkit/ensure`, then toasts what changed and any warnings) and, when `restart_needed` is true, Restart Claude to load changes (`terminal:restart` with `fresh: false`, which resumes the same chat). Claude only reads `.hivemind/mcp.json` when it starts.

Status bar chips (`components/StatusBar.tsx`, right side):

- Tools: "Tools ready" with a check mark, or "Tools: N missing" with a cross when any tool is missing or needs sign-in. It opens the drawer. It shows once the toolkit has loaded.
- Autopilot: shown only while Autopilot is on, as "Autopilot:" with the state symbol and word. It opens the Build view and is marked as a warning while waiting and as bad when the breaker opened.

Both chips and the Build view show a word as well as a color. GitHubView, FilesView and the Build view's rows post the current selection to `POST context` (kind `pr`, `file` or `issue`), and errors there are ignored.

Live updates: `toolkit.json` and `mcp.json` map to the `toolkit` topic, `autopilot.json` to `autopilot`, and the `events` topic also refreshes the `beads` key. The hub ignores `ambient.json` and `ambient-last.txt`.

## Update button

The download button in the title bar, next to the bell, updates Hivemind in two steps: build now, restart later. The code is `lib/update.ts` and `UpdateButton` in `components/TitleBar.tsx`, on the server `src/hivemind/server/app_api.py`, `selfupdate.py` and `devcheck.py`.

The button works when Hivemind is installed editable from a source checkout and `pnpm` is on PATH. Otherwise it stays dimmed and its tooltip says why.

Button states, each a word plus a symbol:

| State | Shows | Click does |
|---|---|---|
| Idle | download icon, tooltip "Check for updates" | Checks, then asks. |
| Checking | `Checking` | Nothing. |
| Update | `Update (n)`, or `Update` when only uncommitted `desktop/` changes exist | Checks, then asks. |
| Python only | `Restart` | Asks, then restarts. |
| Building | `Building` | Shows the log. |
| Built | `Restart to update` | Asks, then installs and restarts. |
| Installing, Restarting | `Installing`, `Restarting` | Shows the log. |
| Failed | `Update failed` | Shows the log, with Try again. |

The flow:

1. Check. A click posts `POST /api/app/update/check`. This is the only time Hivemind talks to the network for an update: it runs `git fetch --quiet`, counts how far HEAD is behind its upstream and reads up to 10 commit subjects. The result is kept as `remote` (`upstream`, `behind`, `ahead`, `checked`, `error`, `subjects`). A branch without an upstream, or a failed fetch, puts the reason in `remote.error`. When nothing is pending (`desktop_changes + behind` is 0 and `desktop/` is clean), a toast says "Hivemind is up to date." with a Rebuild anyway action.
2. Update dialog. It lists What's new (the remote subjects plus the local commits since the installed build), says how many commits the checkout is behind, and offers Build or Pull and build.
3. Build. The button posts `{mode: "build", pull}`. With `pull: true` the server runs `git pull --ff-only` first. A pull that can't fast-forward gives 409 with git's message and nothing starts. Then `selfupdate.start("build")` spawns `python -m hivemind.devcheck desktop-update --build-only` as a detached process (its own process group, outside the app's job, no window, without the server token in its environment) and writes its output to `~/.hivemind/update.log`. You keep working while it builds.
4. Restart to update. When the build finishes the button reads `Restart to update`. The dialog names the workspaces where Claude is working (`busy`, read from each live manager chat's `.hivemind/chat/<chat-id>.json`) and warns that a running turn stops. Confirming posts `{mode: "install"}`, which runs `--no-build`: close the app, run the installer, write `desktop-build.json`, reopen. The server answers 409 "There is no finished build to install." unless `update.json` says `built`. The dialog doesn't mention Keep Claude running yet; `keep_claude: true` in the request body is refused with 422 until that exists.
5. Python-only restart. Changes under `src/hivemind/` need no build, only a new server process. When a `.py` file there is newer than the time the running server started, `python_stale` is true and the button reads `Restart`. Confirming posts `{mode: "restart"}`, which runs `--restart-only`.

A request with no body still runs mode `full`, so an older Desktop keeps working against a newer server.

If a build fails, the old exe is put back and the button shows Update failed. Click it to read the end of the log. Try again re-posts a build; after a failed Python-only restart it asks for the restart again. The palette has Update Hivemind and Restart to install the update (it only acts when a build is ready).

The files, all in `~/.hivemind/`:

- `update.lock`: `{pid, started}`, created with exclusive create by `devcheck` and removed when the run ends. A lock is stale when its process is gone or it is older than 2 hours, and the next run replaces it. A lock file that can't be parsed counts as held for 60 seconds. `running` in the status comes from this file, so an update started in a shell shows up in the button.
- `update.json`: `{v, mode, phase, pid, started, finished, exit_code, head, message}`, written only by `devcheck`. `phase` is `building`, `built`, `installing`, `restarting`, `done` or `failed`; the status reports `idle` when the file is missing. If the phase says an update is active but no live lock exists, the status reports `failed` with "The update stopped before it finished."
- `desktop-build.json`: `{v, commit, built_at, installed_at}`, written after a successful install. An install records the commit that was built, not whatever HEAD is when the installer runs. `desktop_changes` counts commits touching `desktop/` since that commit, and What's new lists up to 10 commits since it.
- `update.log`: output of the update, written by the server when it spawns the run. A run started from a shell prints to that shell's console and leaves `update.log` alone.

`GET /api/app/update` keeps its old fields (`available`, `reason`, `running`, `started`, `finished`, `exit_code`, `log`, `log_path`) and adds `phase`, `mode`, `message`, `head`, `installed_commit`, `desktop_changes`, `desktop_dirty`, `whats_new`, `python_stale`, `remote` and `busy`. It makes no network call, but it runs four local git commands (`rev-parse`, `rev-list`, `log`, `status`) every time. The Desktop polls it every 3 seconds while an update runs and every 60 seconds otherwise. `python_stale` is cached for 10 seconds.

## Manager model

New workspaces run the manager on Opus at high effort. The Manager card on the Team view has a Use Opus or Use Sonnet button that switches it (the same as `hm manager opus|sonnet`): it updates `team.yaml`, the model in `.claude/settings.local.json` and the manager rules in `CLAUDE.local.md`. The running chat keeps its model until you restart it.

## Auto-approve

Auto-approve approves every Hivemind approval prompt and every Claude Code permission prompt through the hook until a time limit passes. It is global: one switch covers every workspace, and it stays on after you close Hivemind. It approves pushes, installs, network commands and edits to settings and secret files too. Only hard blocks (policy denials such as the permission-bypass block) still apply. In full control (below) Hivemind sends no decision at all, so auto-approve does nothing there.

Turn it on in Security, under Auto-approve, with Turn on. A small dialog in `SecurityView.tsx` asks for hours (0.25 to 72, default 1), shows the time it will run until and the warning that nothing is asked in the meantime, and shows the server's 422 text if the value is refused. It is its own modal because the shared `prompt()` dialog has no default value and no place for the server's error. Turn off appears while it is on. The section shows `● Off`, `⚠ On until <time>` or `? Status unknown` when the fetch fails. While it is on, the status bar shows the chip `⚠ Auto-approve until <time>`, and a click opens Security.

The routes are `GET /api/approvals/auto` (`{on, until}`) and `POST /api/approvals/auto` (`{on, hours}`, `hours` from 0.25 to 72, extra fields refused). Posting while it is on starts a new full window from now. `hm auto-approve on --hours N` (default 12, maximum 72), `off` and `status` do the same from a terminal.

The flag is `~/.hivemind/auto-approve.json`, `{"until": <epoch seconds>, "set": <epoch seconds>}`. The cap is enforced when the file is read, not when it is written. `approvals.auto_until()` returns 0 (off) unless `until` is a finite number in the future and at most 72 hours plus a minute away. When `set` is present it must be a finite number that is not in the future and at most 72 hours plus a minute before `until`. A file over 4 KB, a non-number, an infinite or huge value, and a clock set back past the moment it was turned on all read as off.

Always allowed. Security also has an Always allowed section for the open workspace. It lists the actions you approved with an always button, as `<tool> · <detail>` (the server cuts the detail to 300 characters, and the tooltip has the full length). Remove asks `Stop always allowing this? Hivemind asks again next time.` and deletes the rule. `GET /api/ws/{slug}/approvals/always` and `DELETE /api/ws/{slug}/approvals/always/{rule_id}` serve it. A rule's id is the first 16 hex characters of the SHA-256 of its stored `<tool>\n<detail>` text. Rules are added and removed under `approvals/always.lock`. If the lock is busy or the disk write fails when you answer an approval with always, the approval is still answered and the reply says `Approved this time. The Always rule was not saved; choose Always again next time.`

### Mod mode

`hm trust on` puts a workspace in mod mode: the hook records every call and blocks nothing, so agents there can edit Hivemind itself. Agents in a trusted workspace still cannot change auto-approve, mod mode or saved approvals. The hook denies, also in mod mode, a write to the auto-approve flag, `trusted.json` or anything under the `approvals/` folder, and `hm trust on` or `hm auto-approve on` run by an agent. The reason is `Only the user changes mod mode, auto-approve and saved approvals, in the Hivemind window or their own terminal.` (`trust.CONTROL_ONLY`, also `policy.CONTROL_LOCKED`). `hm trust off` and `hm auto-approve off` stay allowed. The check covers file tools and shell commands, including Windows path spellings, 8.3 short names, `~` and `$HOME` shortcuts, `cd` into the home folder first, command variables, backticks and the `hivemind` Python API. Free text in `hm task log N "..."` that only names these files is allowed.

Limit: the hook sees only the command text. A script an agent runs (`python x.py`, `node`, an npm script) can still write the control files, because the path is built inside the running process. For auto-approve, the 72-hour bound in `auto_until()` is the real limit on what a written file can do. `trusted.json` and the saved approvals have no such bound. The lock does not stop agents from reaching these files.

### Full control

When Claude Code runs in auto mode or bypass permissions mode, Hivemind steps aside. The hook reads `permission_mode` from each tool call, and for `auto` and `bypassPermissions` it sends no permission decision and opens no popup: no policy denials, no hard blocks, no Hivemind approvals. Claude Code's own mode decides, so bypass mode runs everything and auto mode's classifier still reviews calls. Agents may read secrets and change auto-approve, mod mode, saved approvals, Claude accounts and other Hivemind settings when Claude Code lets them. Your Stop, Stop agent and Pause buttons still work. In every other mode (Manual, Edit automatically, Plan, dontAsk) everything above applies as before.

Calls that Hivemind would have blocked or asked about, and Claude Code permission prompts, show in Activity with the badge `full control` and in Security with the kind `full control`. See docs/decisions.md, 2026-12-02.

## Files section

The Files view (`views/FilesView.tsx`, parts in `views/files/`) browses, previews, edits and adds files in the open workspace. It talks to the `files/*` routes in `src/hivemind/server/dev_api.py`; `src/hivemind/filekinds.py` decides what kind each file is.

### What each kind of file shows

| Kind | View |
|---|---|
| text | Line-numbered code with a language badge, size, line ending (LF or CRLF) and a Wrap toggle. Editable files open in the editor; the Read-only and Edit switch changes that. |
| markdown | Rendered preview, with Preview, Source and Edit. The preview follows unsaved edits. |
| image | The image on a checkerboard (for transparency) with Fit, 100%, zoom out and zoom in, and the size in pixels once it loads. SVG files also have Source and Edit. Formats the web view can't draw (TIFF, for example) show a card with Open file location. |
| pdf | The web view's PDF viewer in a frame. |
| audio, video | The native player with controls. |
| binary | A card with the name, size, type and the server's note, and Open file location. |

Images, PDFs, audio and video come from `files/raw`. The route needs the bearer token, which `<img>` and `<iframe>` can't send, so the UI fetches the bytes as a Blob and shows them through `URL.createObjectURL`. Every view revokes its object URL when the file changes or the view closes. A file that can't be read shows a plain message (missing, too large, can't be previewed) with Retry.

### Editing and saving

- The editor is a plain textarea with a line-number gutter, so undo and redo, selection, IME input and spell-check settings are the browser's own. Tab indents (two spaces, or every selected line), Shift+Tab outdents, Enter keeps the indentation of the line, Ctrl+S saves and Ctrl+G goes to a line. Press Escape and then Tab to move focus out of the editor. Each key has a button: Save, Revert and Go to line in the status bar.
- The status bar shows Ln and Col, the line count, LF or CRLF, and the word Modified while there are unsaved changes.
- Only strict UTF-8 text up to 2 MB is editable. Larger files show the first 2 MB read-only, and files that aren't valid UTF-8 are read-only with the server's note. Files inside `.git` and `.hivemind` are always read-only here and the server refuses to write them.
- Saving keeps the file's line endings and BOM: the editor works on `\n` text and the server converts it back.
- Every save sends the `mtime_ns` from the last read. If the file changed on disk since then, the server answers 409 and the editor asks: Overwrite, Reload (drops your edits) or Cancel.
- With unsaved changes, opening another file, closing the file, switching views or workspaces, or closing the window from the title bar asks Save, Discard or Cancel. Reloading the page triggers the web view's own warning. Closing the window another way (Alt+F4, the taskbar) is not guarded yet.

### Adding files

- Drag files or whole folders from the system file manager onto the Files view. Dropping on a folder row adds them to that folder, dropping on a file row adds them next to that file, and dropping anywhere else adds them to the workspace folder. A banner names the target folder while you drag. Drags that aren't files (text, links) are ignored.
- Folders keep their structure. Names with `..` segments or a drive letter are never uploaded.
- The Upload button in the toolbar, and Upload files here on a folder's right-click menu, open the system file picker.
- Files upload one at a time with a progress toast. When a file already exists, a dialog offers Replace, Replace all, Skip and Skip all for the rest of that drop.
- Files over 50 MB are refused before upload, and the server refuses them too.
- The body is sent raw (`application/octet-stream`), not as a multipart form.

### Open file location

Right-click a file for Open, Open file location, Copy relative path and Mention in Claude. Right-click a folder for Open folder location, Upload files here and Copy relative path. The toolbar has a button that opens the workspace folder. Open file location calls `files/reveal`, which opens:

- Windows: Explorer with the file selected (`explorer /select,`), or the folder itself.
- macOS: Finder with the file selected (`open -R`).
- Linux: the containing folder with `xdg-open`.

Hivemind never runs a file with its default app, so an executable dropped into the workspace can't be started from here.

### Open in editor

The file viewer's toolbar has an Open in editor button. It calls `POST /api/ws/{slug}/files/open-editor?path=<path>`, which opens the file in the editor named by `editor` in `ui.yaml` or by `HIVEMIND_EDITOR`, or in the first of Zed, VS Code and Cursor that is installed (`editor.open_path`). A toast names the editor (`Opened in Zed.`). The path must be inside the workspace and be a file, otherwise the answer is 404 (`That file no longer exists.`), and an editor that fails to start gives 409. When no editor is found, or the choice is `system`, the file goes to the system default app, except that a file whose extension is in `editor.RISKY_EXTENSIONS` (programs, scripts, shortcuts, web pages and similar) opens its folder instead, so the button cannot run anything.

## Review comments

The Review view and the task drawer take GitHub-style comments on a task. The file format and routes are in the "Review comments" section of `PLAN.md`; the decisions are in `docs/decisions.md` (2026-11-13, task 12). The code is `src/hivemind/reviews.py` (storage, rules, the Outdated check and the texts sent to Claude), `actions.py` (`add_comment`, `resolve_comment`, `delete_comment`, `submit_review`), `server/reviews_api.py`, and in `desktop/src/` `components/ReviewComments.tsx` (`CommentBox`, `Thread`, `FinishReview`, `Conversation`), `lib/reviews.ts` (hooks, `allowedEvents`, `confirmApprove`), `components/DiffView.tsx` (the `onComment` and `below` props) and `views/ReviewView.tsx`.

What the user sees:

- Files changed tab (code pane): hovering a diff line shows a plus button (`Comment on line N`, or `Comment on removed line N`). It opens a comment box under the line with Add single comment and Start a review (Add review comment once a review is pending). Escape cancels and Ctrl+Enter runs the primary button. A draft is kept per file, so switching files doesn't lose it. Added and context lines use the new line number (`side: "new"`), removed lines the old one (`side: "old"`). A line such as `\ No newline at end of file` has no number and can't be commented.
- Pending comments are marked `○ Pending` and only the user sees them. They can be deleted (after a confirm) and can't be replied to or resolved.
- Finish review (code and plan panes, and the task drawer's Conversation tab) opens a dialog with a summary and three events: Comment, Approve and Request changes. The button reads `Finish review (N pending)` and turns primary when N is above 0. Approve and Request changes are disabled with "Only while the task waits for your review." unless the task is `in_review` or `needs_approval` (code) or in a plan stage without an approved plan (plan). Comment and Request changes need a pending comment or a summary. Approve on code closes the dialog and runs the same confirm as the Approve button; the summary survives a cancelled confirm.
- The quick Approve button and Approve plan go through the same `POST review` route, so pending comments are posted with the approval. Approve plan has no confirm, as before.
- Conversation tabs (code pane, plan pane and task drawer) show the submitted reviews as cards (`✓ Approved`, `✗ Changes requested`, `• Commented`), every thread (pending first, then open, then resolved), and a box for a general comment. A thread's location (`path:line`) opens that file in Files changed and scrolls to the thread. The task drawer shows both plan and code threads, each tagged with its target.
- A resolved thread shows as one line, `✓ Resolved: <start of the comment>`, with Show and Hide. Threads whose line changed or disappeared carry `! Outdated`, and appear in a block above that file's diff instead of under a line.

How it works:

- Comments live in `.hivemind/reviews/<task-stem>.json`, written only by `reviews.py` through `atomicio.update_json` under `.hivemind/locks/reviews.lock`. Agents can read the folder and can't write it (a locked folder in `policy.py`), so a comment with `author: "user"` always came from a click.
- Outdated is computed on every `GET comments`: a root line comment is outdated when the task's diff for that path (`reviews.task_diff_text`, the same branch-or-working-tree choice as `GET tasks/{tid}/diff/file`) has no line at the same side and number with the same text. Tasks in status `done` are never outdated.
- Claude hears about a comment through the `notify` field of the route answer: the Desktop emits `terminal:send` with `submit: true` when it is not empty. Single comments, user replies, and reviews with Comment or Request changes have one. Pending comments and approvals don't.
- Claude answers with `hm task comments N`, `hm task reply N <comment-id> "<text>"` and `hm task resolve N <comment-id>`. The author is `HIVEMIND_AGENT` when it is a valid id (not `user`, `hivemind` or `system`), else `claude`. MCP `get_task` lists the open threads too.

The API, under `/api/ws/{slug}/tasks/{tid}/` with the bearer token:

| Route | Does |
|---|---|
| `GET comments` | `comments` (each with `outdated`), `reviews`, and the counts `pending`, `open` and `resolved`. 404 for an unknown task. |
| `POST comments` | Body `{body, target, path, line, side, line_text, pending, in_reply_to}`. `body` is 1 to 20,000 characters. Returns `ok`, `message`, `comment` and `notify`. 422 for a bad shape or a path outside the workspace, 409 with the reason for a rule error (for example a plan comment with a line, or a reply to a pending comment). |
| `POST comments/{cid}/resolve` | Body `{resolved}`. Works on the root of a thread. |
| `DELETE comments/{cid}` | Only the user's pending comments. |
| `POST review` | Body `{event, body, target, override}` with `event` one of `comment`, `approve` or `request_changes`. Posts every pending comment. Returns `ok`, `message` and `notify`. 409 when refused (an approval that isn't allowed, a merge conflict, nothing to post). |

Changes under `.hivemind/reviews/` reach the UI on the `reviews` topic (key `["reviews", slug, tid]`), and the `events` topic refreshes it too, because an agent's edit changes the diff.

## Usage

The manager runs in the chat, and the context ring in `chat/ChatHeader.tsx` opens a Usage popover that mounts `UsageDetails` with `term` set to the chat id from the chat state. The bar reads `.hivemind/usage/<chat-id>.json`, which the chat writes itself from Claude's messages (`agent/normalize.py` builds the record, `ChatSession` saves it with `statusline.trim` and `statusline.save`): `model` is the model selected for the session (from the init message, not the one the model router answered with), `context_window` comes from the latest message usage and the window size Claude reports, `cost` has `total_cost_usd` from the latest result plus the summed `total_duration_ms` and `total_api_duration_ms`, and `rate_limits` come from the `unifiedWindows` of Claude's rate limit events (`utilization` times 100 as `used_percentage`, `resetsAt` as `resets_at`). The file is written at most once per second, the last update is written when the chat closes, and a Stop and reconnect keeps the numbers: Claude restores the session cost when it resumes, and a new server session for the same chat id starts from the saved cost and durations. The record has no effort or line counts, so those items are left out. The rest of this section describes the details and the status line path of a manager terminal, which Desktop no longer starts.

`terminal/UsageBar.tsx` exports `UsageDetails`, the body of the popover for the terminal or chat id passed as `term`. It shows the `5h` and `Week` meters with the time until reset, `Session ~$x.xx` (the tooltip says it is an estimate at API list prices), the model and effort, the context tokens, the run time and the Claude Code version, and how long ago the data arrived. Each fact shows once. The Context meter is in the popover above it, not in `UsageDetails`. An item is left out when Claude Code doesn't send its field (the limits only exist for Pro, Max and Ultra plans and only after the first reply, and `used_percentage` can be null early in a session). A limit window whose reset time has passed is hidden. At 80% an item reads `! high` and turns the warning color, at 100% it reads `! limit reached`. The age reads `updated just now`, `updated 5m ago` and so on, with ` (old)` and the warning color after 30 minutes. A stopped session keeps its last data.

With no data the popover says "Usage shows here after Claude's first reply", and its tooltip lists the reasons it can stay empty: the folder isn't trusted in Claude yet, `disableAllHooks` is on, or the organization manages the status line. The usage-limit resume chip is not here; it is in `BannerStack`.

How it works:

- `server/terms.py` `manager_argv` adds `--settings {"statusLine":{"type":"command","command":"hivemind-hook statusline"}}` to the Claude command line, and a manager terminal gets `HIVEMIND_TERM_ID=<terminal id>` in its environment. `--settings` applies to that process only and writes no file, so the user's own settings are never edited. A `claude` started in a shell tab gets neither. `padding` and `hideVimModeIndicator` are copied from the user's own status line when they have valid values.
- Claude Code runs `hivemind-hook statusline` after each assistant message and at a few other moments (session start, `/compact`, a permission mode change). It reads the JSON on stdin and writes the trimmed fields (model, effort, context, cost, `exceeds_200k_tokens`, the two limit windows) to `.hivemind/usage/<terminal id>.json`. Numbers must be finite and between 0 and 1e13, and text is stripped of control characters and cut, so a malformed payload can't put anything else into the file. Files older than 7 days are pruned when a new one is created. The numbers therefore change after each reply, not while Claude is thinking.
- If the user has their own status line (checked in `.claude/settings.local.json`, `.claude/settings.json` and `~/.claude/settings.json`, in that order, on every run), the command runs it with the same input and prints its output unchanged, with a 3-second limit. If it fails or prints nothing, Hivemind prints its own line, such as `Opus | ctx 8% | 5h 24% | 7d 41%`. The usage file is written before the user's command runs.
- `GET /api/ws/{slug}/statusline?term=<id>` (in `server/terms_api.py`) returns `{usage}` for one terminal id (12 lowercase hex characters, else 422) and re-trims the file it reads. `usage` is `null` when the file is missing or unreadable. `useStatusline` in `lib/queries.ts` asks for one id and has no polling: changes under `.hivemind/usage/` reach the UI on the `statusline` topic.
- While a custom status line is set, Claude Code hides its own footer hints (`esc to interrupt`, `? for shortcuts`) in a manager terminal. There is no switch to turn the bar off yet.

## Claude accounts

Task 18 (2026-11-21). Desktop can hold several Claude accounts and move the manager's Claude from one to another, resuming the same chat. The contracts are in PLAN.md under "Claude accounts (task 18)". Hivemind never reads or stores a login token.

What an account is. An account is a Claude Code config folder, `~/.claude-<name>`, with its own login. `default` is your normal `~/.claude` (or the folder in `CLAUDE_CONFIG_DIR`) and has no folder of its own. Names are lowercase letters, digits and dashes, start with a letter, and are at most 24 characters. `default` and `mem` are reserved. The list is `~/.hivemind/accounts.json` (at most 20 accounts) and the active one is `claude_account` in `~/.hivemind/ui.yaml`. With only the default account nothing changes: no file is written and Claude starts as before.

What is shared. Adding an account links `projects`, `plans`, `plugins`, `skills`, `agents`, `commands` and `file-history` to the default folder (directory junctions on Windows, no admin rights needed; directory symlinks elsewhere). So these are the same on every account:

- chats, and Claude's auto-memory, which lives inside `projects/<folder>/memory/`
- plans, plugins, skills, agents and commands
- the rewind checkpoints in `file-history`
- `CLAUDE.md`, through one line: the account's `CLAUDE.md` is `@~/.claude/CLAUDE.md`, so an edit to the default file reaches every account at its next session start. Text you add below that line (for example through `/memory` while on that account) stays on that account. If the default path holds a `#`, a backslash or a tab, Claude Code's import parser can't read it, and `CLAUDE.md` is copied once instead.

What is not shared. The login (`.claude.json`, `.credentials.json`), up-arrow prompt history, `policy-limits.json`, `remote-settings.json`, `sessions` and the rest of the folder stay per account. `settings.json` is copied once when the account is added, minus any `env.CLAUDE_CONFIG_DIR`, so later changes to the default one do not reach it. `mods` and `dev-mods` are not shared. `.hivemind/memory` and claude-mem's `~/.claude-mem` do not depend on the account.

Adding and logging in. Settings > Claude accounts > Add account, the palette command `Claude account: add…` and the chip's `Add account…` ask for a name, create the folder and open a terminal tab `Log in: <name>` that runs `claude auth login` for it. The login is a command, never a Claude session, so no workspace hook runs and `.hivemind/session.json` is left alone. With no workspace open the account is added and you click Log in again in Settings once one is. A new account needs a login before you can switch to it, and `Log in again` repeats it later. `hm account add <name>` does the same from a shell.

Switching. Click the account chip in the title bar (an icon and the email, or the name when no email is known), then click an account: two clicks. The same switch is in the palette (`Claude account: switch to <account>`), in Settings (`Use`) and in `hm account use <name>`. Each row of the chip menu shows the last 5-hour and weekly use Hivemind saw for that account.

- If Claude is working in some workspace, a confirm names those workspaces first, and the running turn stops. With nothing running there is no confirm.
- Every manager chat in this server moves to the new account: its Claude process stops, and your next message starts Claude on the new account and resumes the same chat. A chat already on the target account is left alone. A toast and a line in each moved chat ("Switched to <email>...") confirm the switch, and the usage bar shows the 5-hour and weekly use Hivemind last saw for the new account, with its age, or no limits when none was seen yet. Fresh numbers arrive with Claude's first reply on the new account. Shells and command terminals are not restarted and keep the account they started with. New shells use the new account.
- The chip shows a warning mark when the manager of the open workspace still runs on another account than the active one (for example after `hm account use`, or in a second window). Switching or restarting Claude clears it.
- A switch is refused only when the account's folder is missing, when it has no login yet, or when `ui.yaml` can't be saved. Nothing restarts in those cases.
- The first time an account opens a workspace, Claude Code asks whether to trust the folder. Answer it in the Terminal view. The usage popover stays empty until you do.

Limit toast. When the active account reaches 100% in a 5-hour or weekly window that has not reset yet, Desktop shows one sticky toast: `<account> reached its 5-hour limit`, with a button `Switch to <other>` for the account with the least use (an account with no usage seen counts as 0). It appears once per account, window and reset time, and only when another account is usable. Hivemind never switches by itself.

What agents are denied. Claude in a workspace runs under the same hook rules as before, plus these for accounts:

- `~/.hivemind/accounts.json` is locked, and `hm account add|use|rename|remove|login` is denied, also in mod mode. So Claude can't switch accounts or add one.
- Login files (`.credentials.json`, `.device-keys.json`) can't be read, written, copied or searched in any Claude folder, and neither can a whole Claude folder (`cp -r ~/.claude-work`, `tar`, `robocopy`, `cat ~/.claude-work/*`) or a search over one or over the home folder. The deny text is `LOGIN_REASON`. Mod mode bypasses these denies and records `bypassed`, like every other deny that is not a control deny.
- Because of the home-folder rule, a command that names a drive root such as `C:\` (or `/` on macOS and Linux, outside text filters like `tr` and `cut`) or the home folder as an operand (`cd ~ && git status`, `git clone <url> ~`) is denied too. The deny says to name a narrower folder. The same applies to a content search with no path when the working folder is the home folder. Plain listings such as `ls` and `dir` still pass.
- Writing the folder of another account (for example its `settings.json`) needs approval like `~/.claude`.
- A commit message, task log or worker brief that spells a login file name is denied. Write "the login file".
- The hook is a pattern list. A command that builds the path at run time (`python -c` joining strings) gets past it, so Claude Code's own permission prompts remain the safety net.

Repair, rename, remove. `Repair` in Settings (shown when the folder is missing or a problem other than a missing login is listed) recreates a missing folder and missing link targets and points links that go elsewhere back at the default folder. It never replaces a real folder. `Rename…` changes the name only: the folder keeps `.claude-<old>`, and adding `<old>` again is refused. `Remove…` forgets the account and deletes the shared-folder links only. The folder, its `.claude.json` and its login stay on disk, and adding the same name again adopts the folder, with no new login. Remove is refused for the default account, the active account and an account a manager in this server runs on. Close Claude on the account in every other Hivemind window first: links removed under a running Claude make it recreate real folders. `hm account remove` and `rename` from a shell can't see or update the sessions of a running Desktop.

`CLAUDE_CONFIG_DIR` already set. When the server's environment has it, that folder is the default account (Settings shows `(from CLAUDE_CONFIG_DIR)`), terminals on the default account inherit it, and links point at it. A terminal on another account gets its own `CLAUDE_CONFIG_DIR` and also `HIVEMIND_CLAUDE_BASE`, the original value (empty when it was unset), so `hm account` and the hook still find the default folder from inside an account shell.

Shells keep their account. A shell tab runs with the account that was active when it opened, so `claude` there uses that account until you open a new shell. Only the manager chats of Desktop move with a switch. A `claude` you run in a shell tab keeps your own status line, so its usage is not counted per account.

CLI. `hm account list` prints one line per account (`* ` marks the active one) with the email, folder and status, and each problem under it. `hm account add <name> [--no-login]` adds an account and runs `claude auth login` unless `--no-login`. `hm account use <name>` sets the active account for the next Claude start. `hm account rename <old> <new>`, `hm account remove <name>` and `hm account login <name>` do what they say. Errors print the message and exit with 2.

Routes (`server/accounts_api.py`, bearer token like every other route; `{name}` is `default` or a valid account name, else 422):

- `GET /api/accounts`: `{active, home, env_override, accounts, running}`. Each account has `name`, `dir`, `default`, `exists`, `email`, `problems` and `usage`; each running entry has `slug`, `workspace`, `term`, `account` and `busy`. Each running entry is a manager chat, and `term` is its chat id. It also saves the newest limits of each chat.
- `POST /api/accounts` with `{name}`: adds the account and registers the `hivemind` MCP server in its `.claude.json`. Answers 201 with `{account, notes, results}`, or 409.
- `POST /api/accounts/switch` with `{name}`: answers `{active, restarted, failed, snapshot}`, where each `restarted` entry is `{workspace, chat_id}`. 404 for an unknown name, 409 for a missing folder, a missing login or an unsaved `ui.yaml`. A chat that can't move (its account folder is missing, or Claude doesn't stop within 20 seconds) is listed in `failed`.
- `POST /api/accounts/{name}/login` with `{slug}`: opens the `claude auth login` terminal in that workspace and answers its terminal info. 409 when `claude` is not on PATH or there are too many terminals.
- `POST /api/accounts/{name}/repair`: answers `{account, notes, results}`.
- `POST /api/accounts/{name}/rename` with `{new_name}`: answers `{account}`, or 409.
- `DELETE /api/accounts/{name}`: answers `{ok, notes}`, or 409 for the default account, the active account or an account in use in this server.

The hub has an `accounts` topic: a change to `accounts.json` or `ui.yaml` updates the chip in every open window.

## Shell

The desktop UI uses the Midnight design (see Design and fonts above). The reasons for the layout are in docs/decisions.md and the contracts are in PLAN.md.

Layout. A caption strip on top holds the drag region, the Live pill, the account chip, the update button and the window controls. Below 960 CSS px it also holds the Menu button. Under it are the sidebar (232px), the main column and an optional drawer. The sidebar has the hivemind wordmark with the Notifications bell, a search button that opens the CommandBar, the grouped navigation (Work, Code, Integrations, Setup, see Navigation below) and an account card with the workspace name and branch that opens Workspaces. There is no top navigation and no status bar.

Command bar. `ui/CommandBar.tsx` is the one search surface. Ctrl+K or Ctrl+Shift+P opens it in `commands` mode, Ctrl+O in `workspaces` mode and Ctrl+P in `tasks` mode (`PaletteMode` in `store.ts`). In `commands` mode it has scope chips (All, Agents, Files, PRs, Gelato orders while the station is on, Actions). Tab and Shift+Tab cycle the scope. A leading `@`, `#` or `>` on an empty input picks Agents, PRs or Actions. File matches come from `files/search` after a 250 ms pause and need two characters. The first six results are numbered. In the All scope a plain 1 to 6 on an empty input opens that result; Alt+1 to Alt+6 works in every mode and while typing. Enter opens the highlighted result. With no result it sends the text to the manager, except while file matches are still loading, when it does nothing. Ctrl+Enter and the Send to manager button always send. Every action in it comes from `lib/commands.ts`.

Higher contrast. Settings, Appearance has a Higher contrast switch (`store.contrast`) that sets `data-contrast="more"` on `<html>`. The terminal raises `minimumContrastRatio` to 7 while it is on. Motion (follow system, reduce or full) is the other appearance setting; there is no glass setting.

Claude chat. The manager runs only in the chat; Desktop never starts a manager terminal. `TerminalPanel` is mounted once in the same place in every layout (the section `#claude-terminal`, named "Claude chat"), so changing view never restarts the chat. Its body is `ChatView`. Under it is the shell drawer, which holds only the user's own shells (xterm.js); it is absent when no shell exists and opens on New shell and on `terminal:attach`. Opening a workspace lands on Home (`chat`), which shows only the chat. Other views can show the Claude panel at the right or bottom (`panelMode`), or hide it and use the MiniComposer at the bottom of the main column. `terminal:send` and `terminal:restart` with `fresh` reach the chat through `POST chat/send` and `POST chat/new`. See "Manager chat" for the protocol.

Where the status bar's items went: sync state is a badge on the GitHub row and a header alert; model and usage are in the Claude panel header (the model chip and the usage ring, which fills yellow with the share of the 5-hour limit used, warns from 80%, and opens the context meter and usage rows); workspace and branch are in the sidebar account card; Remote on or off is a button in the Claude panel header; agents working, waiting reviews and Gelato drafts are sidebar row badges; Autopilot, auto-approve, tools missing, paused, approvals and security are alert chips in the page header that show only when something is not normal; Live or Offline is the caption strip pill; the version is in Settings, About.

## Navigation

Task 23 (2026-11-24). The contract is PLAN.md, "Accessible, roomy, simple desktop (task 23)", and the reasons are in docs/decisions.md under the same task. View ids did not change. `views/registry.ts` gives every view a section; the section comes from the view and is never saved, so `hm desktop --view <id>`, the saved `view` and the `view.*` palette commands keep working.

Task 24 (2026-12-01) replaced the rail with the Midnight sidebar. Sidebar rows group view ids; a view that has no row of its own is a tab on its row's page (`SAME_PAGE` in `views/ViewHost.tsx`), so every old id still opens.

| Group | Row | Views |
|---|---|---|
| Work | Home | `chat` |
| Work | Inbox | `inbox`, `security` |
| Work | Review | `review` |
| Work | Agents | `team`, `channels` |
| Work | Plans | `plans` |
| Work | Tasks | `board`, `build` |
| Work | Notes | `notes` |
| Code | Workspace | `files` |
| Code | Run & preview | `run` |
| Code | GitHub | `git`, `github` |
| Code | History | `history`, `activity` |
| Integrations | Gelato Connect | `gelato`, `gelato-area`, `gelato-drafts`, `gelato-skills`, only while the station is on |
| Setup | Context | `context`, `memory` |
| Setup | Usage | `usage` |
| Setup | Environment | `environment` |
| Setup | Settings | `settings` |

Home (`chat`) has a Notes card in its right column, under Agents: the most recently edited note in a textarea that saves through the same hook (`views/noteDraft.ts`) as the Notes page, with New note and All notes (opens `notes`). With no notes the first keystroke creates one.

The bell next to the wordmark opens `notifications`, and the account card opens `home` (Workspaces).

- Sidebar (`components/shell/Sidebar.tsx`). Rows use `aria-current="page"`. Badges are a symbol plus a count with a spoken label. With no workspace open the rows use `aria-disabled`, and a click says "Open a workspace first".
- Narrow windows. Below 960 CSS px the sidebar hides and a Menu button in the caption strip opens `NavDrawer`, a left `Drawer` (`id="nav-drawer"`, `side="left"`) with the whole tree. Its section headings are h3 because `Drawer` renders the h2.
- Focus and title. `lib/focus.ts` `goToView` moves focus to the new view's h1 (`tabIndex=-1`) on every navigation, and `document.title` becomes "View · Workspace · Hivemind". In the Claude section the h1 is visually hidden inside `#claude-terminal`, because the main view is hidden there.
- Skip links. "Skip to main content" focuses `main#main`. "Skip to Claude" focuses `section#claude-terminal` and opens Claude when the panel is hidden; it is absent with no workspace.
- Panes. F6 and Shift+F6 (`lib/panes.ts`) cycle sidebar, main, Claude terminal and composer. They skip hidden panes and do nothing while a modal is open.
- Zoom. `store.zoom` runs from 0.8 to 3.0 in steps of 0.1 and goes to Tauri's `getCurrentWebview().setZoom` (permission `core:webview:allow-set-webview-zoom`). Ctrl+= and Ctrl+- are marked `notInTerminal`, so inside `.xterm` they reach Claude Code. WebView2's own zoom keys stay off because they bind Ctrl+0. The xterm view calls `fit()` after a zoom change. Zoom does nothing in the browser preview.
- Palette commands: one `section.*` per section, `zoom.in`, `zoom.out`, `zoom.reset`, `pane.next`, `pane.prev`, `a11y.screenReader`, `motion.system`, `motion.reduce`, and `motion.full`.

## Accessibility

The target is WCAG 2.2 AA. PLAN.md, "Accessibility floor", lists what must hold; docs/TESTING.md, "Accessibility tests", lists how it is checked.

Shared parts. Use these instead of building new ones:
- `lib/roving.ts`: `useRoving(ref, { orientation, selector, loop })` returns `{ onKeyDown, focusIndex }` for the sidebar, menus, lists and grids (the board uses the grid form: Up and Down inside a column, Left and Right across). `aria-disabled` items stay in the set; native `:disabled` items are skipped.
- `ui/SegmentedControl.tsx`: `SegmentedControl` with a tabs kind (tablist) and a radio kind (radiogroup), both with arrow keys, Home and End, and `SegmentedTabs`, a tablist linked to its tabpanel (Gelato areas, TaskDrawer, Review, Build). Source control uses `views/scm/ScmTabs.tsx`.
- `components/PickList.tsx`, `components/LoadState.tsx` (`Loading`, and `Failed` with Try again), `components/EmptyState.tsx` (`{ icon?, title, body, action?, secondary? }`) and `components/ErrorBoundary.tsx`, which wraps every page in ViewHost and shows "This page hit an error." with Try again.
- `lib/overlays.ts`: the overlay stack (`pushOverlay`, `popOverlay`, `isTop`, `useOverlay`) used by Modal, Drawer, CommandPalette, Menu and ContextMenu. Escape and the Tab trap act only on the top overlay. Focus returns to the opener, or to `#main` when the opener is gone, and never takes focus back from somewhere it already moved. Backdrops close on click only when the press also started on the backdrop (`backdropClicked`); no action runs on a pointer down.
- Modal: the title is an h2, the body is the `aria-describedby` target, and the `danger` tone makes it an `alertdialog` (approvals, deletes).
- Toasts: two live regions inside `.toasts`, `role=status` for info, success and warning and `role=alert` for errors, each with a hidden kind word ("Error:"). Info, success and warning last 6 s (`TOAST_MS`) and pause on hover or focus. Errors, toasts with an action and `ms=0` stay until dismissed. At most 5 show. `run(fn, { failed })` titles the error toast; a network failure reads "Hivemind's server isn't answering. It restarts on its own; try again in a few seconds."
- Terminal: screen reader mode follows `store.screenReader`, `minimumContrastRatio` is 4.5 (7 in higher contrast), and `.xterm-host` carries `data-scroll-2d` and a hidden hint naming F6 and Ctrl+K. Terminal tabs are a tablist with manual activation; each close button sits next to its tab but outside the tablist.
- Markdown demotes headings one level so each view keeps one h1, underlines links and names an empty link by its href.

Styles. `styles/a11y.css` holds `.sr-only`, `.skip-link`, the focus ring (2px solid `--accent`, 2px offset, on `:focus-visible`), the motion rules and a `forced-colors` block. Nothing sets `outline: none` without a replacement ring. Text colours come from tokens, and disabled controls use `--ink-faint` text on a `--bg-200` fill, never opacity, so the contrast test can measure them.

Reflow. At 320 CSS px wide nothing scrolls the page sideways. The two-dimensional surfaces WCAG 1.4.10 exempts carry `data-scroll-2d` and scroll inside themselves: the terminal, the diff view, the board body, the file tree and code editor, Gelato's ResultTable and the GitHub runs table. The Playwright overflow check skips them.

Rules for new UI, as listed for CLAUDE.md: every view passes axe; contrast comes from tokens; use the Midnight `--space-*`, type and `--radius-*` tokens, no raw px; targets at least 24px; no `outline: none` without a ring; every overlay returns focus.

## Spacing and type tokens

The tokens are in `styles/midnight.css`.

| Group | Tokens |
|---|---|
| Spacing | `--space-1` to `--space-7`, `--space-9` and `--space-10`: 4, 8, 12, 16, 20, 24, 28, 36 and 40 px |
| Type | `--display-xl`, `--display-lg`, `--stat`, `--display-md`, `--display-sm`, `--body`, `--body-strong`, `--nav`, `--control`, `--caption`, `--micro`, `--terminal` and `--code-sm`. Each is a `font` shorthand (weight, size, line height and family), used as `font: var(--caption)`. `--display-xl` and `--display-lg` also have a `-tracking` token |
| Radius | `--radius-xs` 7, `--radius-sm` 12, `--radius-md` 14, `--radius-lg` 18, `--radius-xl` 22, `--radius-2xl` 26 and `--radius-pill` 999 px. Circles use `50%` and resets use `0` |
| Line height | `--lh-tight` 1.3, `--lh-body` 1.55, `--lh-code` 1.45 (app block) |
| Layout | `--page-pad` 28px, `--section-gap` 36px, `--block-gap` 16px, `--measure` 72ch, `--content-column` 900px (app block), `--sidebar-width` 232px and `--content-max` 1360px |

A `font` shorthand resets weight, line height and family, so a rule that needs another weight sets `font-weight` after it.

Below 480 px, `base.css` drops `--page-pad` to `--space-4` and `--section-gap` to `--space-6`. `.view-body` pads with `--page-pad` and caps content at `--content-column` through `padding-inline-end`, so the scrollbar stays at the window edge; wide views use `className="view-body wide"`. Text under 12px exists only in `em` where 12px can't fit: the sidebar badge and the initials in small hexes.

`src/test/spacing.test.ts` reads every CSS file under `desktop/src` and fails on:
- a raw length in padding, margin or gap (`0`, `1px`, `2px`, `%` and anything inside `var()` are allowed), or a `--space-N` or `--sp-N` name that is not a Midnight spacing token;
- a `font-size` that is not `inherit` or an `em` or `%` value, and a `font` shorthand that is not `inherit` or one `var()` of a Midnight type token;
- a `border-radius` with a raw length or a radius name that is not a Midnight token (`0` and `%` are allowed);
- `height` on a text control (button, input, select, textarea, `.btn` and the `hv-*` controls) without a `width`, where `min-height` is right;
- a px `width`, `height`, `min-width` or `min-height` under 24 on a small control selector (`.btn`, `button`, `[role=...]`);
- `outline: none` or `0` with no `box-shadow` or border ring in the rule and no `:focus-visible` outline in the file.

Its `BASELINE` of allowed hits per file is empty, so any new hit fails. A count below the baseline also fails, so the list can only shrink.

## Gelato station

Task 22, finished in task 23. The contract (file formats, areas, prompts, gates, routes and policy) is PLAN.md, "Gelato station (task 22)"; the reasons and limits are in docs/decisions.md under tasks 22 and 23. Hivemind never runs the Gelato CLI and never contacts Gelato: the station types fixed prompts into the manager's Claude terminal and shows the JSON files Claude writes to `.hivemind/gelato/`.

Code:
- `src/hivemind/gelato_skills.py`: reads the installed plugins (`installed_plugins.json`), the `enabledPlugins` flags, the skills, the API catalog and the Gelato home's `installed.json` and `latest.json`. It never reads `session.json` or `~/.gelato-connect-apis/`.
- `src/hivemind/gelato_station.py`: `AREAS`, the file readers with their caps and text cleaning, `validate_draft`, decisions (exclusive create, frozen body file, `body_matches`), the prompts, the gate, `prune`, `ensure_layout` and the `CONTRACT` text.
- `src/hivemind/server/gelato_api.py`: the routes under `/api/ws/{slug}/gelato`. `_gate_and_submit` runs the gate, re-hashes the body for confirm and resend, then `TermSession.claim(resume.QUIET_S)`, then `submit`, in one worker thread.
- `desktop/src/lib/gelato.ts` (queries, the unpersisted `useGelatoUi` store, actions) and `views/gelato/`: `GelatoOverview`, `GelatoArea` with `ResultTable`, `GelatoDrafts`, `GelatoSkills`, `AskDialog` and `GelatoStates` (`GelatoOff`, `GelatoSetupNeeded`, `GelatoStatus`).

Switch. Gelato is on by default in every workspace. The toolkit row carries `optional: true`, so a missing plugin never counts as "Tools missing". `toolkit.json` has `toggles_version` 2, and a stored `gelato: false` counts only with that version. "Hide Gelato here" and the Environment and tools drawer switch write it.

Drafts and Confirm:
- The Changes table lists every leaf of the body, so Claude can't hide a field by copying it into `before`. Real changes come first (Changed, Added, Removed), then the leaves whose value matches Claude's `before`, labelled "Sent as reported". The column for `before` is "Claude's report of current values", because Claude writes it. A list over 500 rows says how many it left out.
- Show full body shows the exact JSON in a scrollable `pre`, never clipped.
- Non-ASCII keys and values are tagged "non-ASCII", and the Confirm modal counts them ("2 fields have non-ASCII characters.").
- The detail pins the version you read. When the draft file changes underneath, it keeps that version, says "This draft changed while you were looking." and offers Show the new version. The Confirm modal posts the sha of the draft it showed.
- Delete drafts confirm in an `alertdialog`, commits in a warning dialog. Discard and Send to Claude again ask first. Send to Claude again shows only for drafts this server process confirmed.
- The server rejects draft numbers over 2^53, which JavaScript can't hold exactly.

Dashboards. ResultTable is a `<table>` with a `<caption>` and `th scope="col"` inside a focusable, named scroll region marked `data-scroll-2d`. It shows 50 rows until Show all. Each row's menu and right-click offer Copy cell and Copy row; both replace tabs and line breaks with spaces and put a `'` before a cell that starts with `=`, `+`, `-` or `@`, so a spreadsheet doesn't run it as a formula. A polite announcer says "{Area} refreshed, {n} rows" or "{Area} refresh timed out" once per change.

Untrusted text. Everything from Connect renders as plain text: no Markdown, no `dangerouslySetInnerHTML`, no link, image or `href` built from data. `.gelato-text` uses `unicode-bidi: isolate`, and an `aria-label` or `title` built from data is cut to 200 characters. The server strips `scan.HIDDEN_CHARS` from display strings.

Prompts. A Gelato query by the manager may show Claude Code's own permission prompt, because the CLI script lives under `.claude/plugins/`. A commit or delete without a matching confirmed draft shows Hivemind's approval popup naming the command (the G10 guard in `policy.py`).

## Plans view

`views/PlansView.tsx` (activity bar, right after Review) lists every plan for the open workspace, newest first, with a search box, a source filter (`All sources`, `Hivemind tasks`, `Claude Code`) and a rendered preview. Each row shows a source word (`Task` or `Claude Code`, plus `subagent`), the title, the age, and for task plans `task N` with its status word or `task removed`. The detail header has a button that opens the linked task's drawer, the status, `plan review` and `plan approved` words, Open in editor, Copy path and the file's path.

Where plans come from:

- `Task` plans are the files in `.hivemind/plans/`, linked to the task with the same file stem.
- `Claude Code` plans are plan-mode files from the `plansDirectory` folder (when the user's settings set one inside the workspace) and from `~/.claude/plans`. A file is listed only when its name is the `slug` of one of this workspace's Claude sessions (read from the tail of the session transcripts), so other projects' plans never show up. `docs/decisions.md` has the matching rule and its limits.

The routes are in `server/plans_api.py` (`GET /plans`, `GET /plans/{source}/{name}`, `POST /plans/{source}/{name}/open`) and the file logic is in `src/hivemind/plans.py`. The view is read-only: nothing edits, moves or deletes a plan.

Live updates: changes under `.hivemind/plans/` and task status changes arrive on the `tasks` topic, which refreshes the `plans` and `plan` query keys. Claude Code's folders are not watched, so those plans appear when the window gets focus or when Refresh is pressed. The footer says when some older sessions were not checked yet.

The session panel next to the chat (`views/HomeColumn.tsx`, shown or hidden by the header's `chat-panel-toggle`, saved as `sessionPanel`) has Approvals, Team, Plan, Notes, Shells and Changed files. The Shells card lists the background shells Claude started (running first, at most three) with each one's status and last four lines of output, read the same way as Run & preview (`useShellOutput`, every 1.5 s while a shell runs). A running shell has a Stop button that asks first and then ends the shell and every process it started, the same as Stop in Run & preview (`stopShell` in `views/team/shells.ts`). All shells opens `run`. Its Plan and Pull requests tiles were removed on 2026-12-02; the Plans view shows each plan's steps done and the GitHub view lists pull requests. Every Team row except the Manager has an X button ("Remove <name> from the list", shown on hover or focus) that takes the agent off the list in this app only. The choice is saved per workspace in `hiddenAgents` (newest 300 kept). A removed chat subagent stays hidden, and removing the one whose thread is open goes back to the manager thread. A removed team or overview agent comes back when it does something new (its `last_ts` is later than the removal). Nothing is deleted from `team.yaml`; the Team view still manages agents.

## Source control and pull requests

Push and pull state, the sync banner and the pull request flows (task 15). The contract is the "Source control and pull requests" section of PLAN.md.

- Diff style. The file list of Source control has Side by side and Unified buttons (`aria-pressed`), and the palette has `Diffs: side by side` and `Diffs: unified`. The choice is `diffStyle` in the app store and applies to every `DiffView`. Unified is the default.

- State words. `GET /api/ws/{slug}/git/sync?branch=` feeds `useGitSync` in `lib/gitsync.ts`. Every state shows a symbol and a word: `✓ Up to date`, `↑ 2 to push`, `↓ 3 to pull`, `↕ 2 to push, 3 to pull`, `○ Not published`, `○ Upstream deleted`, `! No remote`, `! Detached HEAD` and `○ No commits yet`. A behind count says "as of the last fetch, 5 minutes ago" or "never fetched". Source control polls every 4 seconds and the status bar every 10, so a commit Claude makes in the terminal shows up within a few seconds.
- One primary button per state in the Source control header: Add a remote, Publish branch, Push N commits, Pull N commits (Push is disabled when diverged, with the reason as its tooltip) or Create branch here. Fetch is always secondary. A branch that tracks a differently named upstream, or whose `push.default` is `nothing`, or whose `pushRemote` is a URL, gets no Push button and the text "<branch> tracks <upstream>, which has a different name. Push it from a terminal." Nothing in Desktop sends `force`.
- Sync banner. The Changes tab shows a banner under the commit box when something is unpushed or unpulled. Show commits lists "Will be pushed" and "Will be pulled" with short sha, subject, author and time.
- Commit and push. A button next to Commit (Commit and publish when the branch is not published). Ctrl+Enter commits only. After Commit, a toast says "Committed on main. Not pushed yet." with a Push action. With no remote it says the commit stays on this computer. On a branch with no commits yet, a push answers "There are no commits yet. Make the first commit, then push."
- A rejected push shows a "Pull first?" confirm with Pull and push. A shared busy store disables every Push, Pull and Fetch button while one runs.
- Status bar. Next to the branch, a button with the state words when the branch is ahead, behind, diverged, not published or upstream deleted. It opens Source control and is hidden when the branch is up to date.
- Palette commands: Push current branch, Pull current branch, Fetch from remotes, and View pull request for this branch (the only one that may call gh, because it is a click).
- Pull request list and header words: `● Open`, `◌ Draft`, `✓ Merged`, `✗ Closed`, `✓ Approved`, `✗ Changes requested`, `• Review required`, `✓ Checks passing`, `✗ 2 checks failing`, `○ Checks running`. A fork PR shows `owner:branch`.
- Detail toolbar. Buttons: the primary action for the state (Merge, Review, Ready for review or Reopen), then Review, Edit, Check out and Open on GitHub. Merge is a secondary button when it is not the primary. The menu keeps Mark ready, Convert to draft, Ask Claude to review it, Close and Reopen. A failed load shows the error with Try again.
- Review dialog. A summary with Write and Preview and the choices Comment, Approve and Request changes. Approve and Request changes are disabled on your own PR with the reason. The dialog is the confirmation.
- Edit dialog. Title, base, body, reviewers and labels. Only the changes are sent, as add and remove lists.
- Merge dialog. Only the methods the repo allows, the repo's default method selected, warnings for failing or running checks, requested changes, required review and a merge state of behind, blocked or unstable. It pins the head commit so it never merges commits you did not see. With Delete branch ticked, the server refuses before calling gh when the local branch holds commits that exist on no remote, or when it is checked out with uncommitted changes to tracked files. The reason shows in the dialog, which stays open. The dialog is the confirmation, so there is no second confirm.
- Checks tab. A symbol and word per check (a hyphen for Skipped), the name, the workflow and a Details button. It loads when the tab opens.
- Files tab. Built from the diff, each file clipped to 2,000 lines, at most 300 files and 60,000 lines. A file that was not sent says to open it on GitHub.
- New pull request dialog. It first looks for an open PR for the head and shows View pull request when there is one. Otherwise it lists the unpushed commits under "Push these commits before opening the pull request" (forced on when the branch is not published, creation blocked when diverged), plus reviewers, labels, a Write and Preview body and the compare's commits and files. A head equal to the base shows "Create a branch for these commits first, then open the pull request from it." with a Create branch button. After success the PR opens in the GitHub view and the toast has Open on GitHub.
- Source control never calls gh by itself. View pull request comes from cached GitHub data, and Refresh looks the branch's PR up again only when gh is cached as signed in.

## Claude sessions and notes

Each workspace's Claude runs in `hm serve` and keeps running while you switch workspaces. Opening a workspace resumes its last chat; the history button in the Claude panel (Ctrl+Shift+H) lists every saved chat and resumes any of them. Claude Code itself stores the transcripts under `~/.claude/projects/`.

Chat titles. The history dialog shows each chat's title, taken from the last `ai-title` or `custom-title` line in its transcript (whitespace collapsed, at most 120 characters), with the first message under it. The search box matches the title too, and a chat with no title shows its first message. `GET /api/ws/{slug}/chats` rows have a `title` field.

The chats list merges the manager chat index (`.hivemind/chat/index.json`) with the workspace's Claude Code transcripts, one row per session id. A row has `id` (the session id), `started`, `updated` (seconds), `first_prompt`, `title`, `tasks`, `context_tokens`, `total_tokens`, `source` (`chat` when Hivemind's chat has the session, else `transcript`) and `chat_id` (null for `transcript`). A chat that has no transcript in the list takes its first message from its own saved items. The response also has `last` (the open chat's session id, else the one in `session.json`) and `running`: `{chat_id, state, session_id}` for the workspace's chat, or null before the chat exists.

`POST /api/ws/{slug}/chat/resume` with `{session_id}` (8 to 64 hex digits and dashes, else 422) stops the current chat's process and switches the chat to that session. It reuses the chat id the index has for the session or makes a new one, loads the saved items (or builds them from the transcript when the chat has no saved items) and answers the chat state. Claude starts on the next send, after Hivemind checks for a busy background session of that chat (409 with its message). Desktop reaches it through `terminal:resume {sessionId}`, from the Chats dialog and the History view, and asks first when a turn is running.

The Inbox header has a Clear handled button while the All or Handled list shows allowed or quarantined security flags. It hides them from the Inbox (`POST /api/ws/{slug}/security/clear`, stored as `cleared` in `security-resolved.json`). The Security tab still lists them, and the security log is not changed.

Notes live in `.hivemind/notes/` as Markdown files. Ctrl+Alt+N adds a quick note to Inbox from anywhere.

## Manager chat

The manager runs only in a native chat that drives Claude through the Agent SDK (task 25). The file formats and the protocol are PLAN.md, "6.2b Manager chat files (task 25)"; the code is `src/hivemind/server/chat_api.py` (routes and socket), `src/hivemind/agent/session.py` (`ChatSession`, `ChatManager`) and `desktop/src/chat/` (`socket.ts`, `store.ts`, `ChatView.tsx`). Desktop never starts a manager terminal. The user's own shells stay in the shell drawer under the chat. The manager terminal routes in `server/terms_api.py` (`POST /api/ws/{slug}/terminals` with `kind: "manager"`, which is the default kind) are unused by Desktop, and a test (`terminalpanel.test.tsx`) fails if the panel posts one. Every caller that used to type into the manager terminal sends to the chat through `chat_api.manager_target`.

Socket. `WS /api/chat/{slug}` has the same host, origin and token checks as the terminal socket. It closes with 4401 when the check fails and 4404 for an unknown workspace. The client's first message must arrive within 15 seconds and must be `{"t": "subscribe", "epoch": "<epoch>", "after_seq": 120}`; both fields are optional and sent when the client holds a cursor. Anything else, or no message, closes the socket with 4400 (a binary first frame counts as bad). 4401 (bad auth) and 4404 (unknown workspace) are not retried by the client. After that the server ignores what the client sends, so every client action is a POST. Every message is JSON with a `t` field.

Server to client:

- `{"t": "snapshot", "epoch", "seq", "items", "order", "state"}`: sent when the epoch differs, the cursor is missing, negative or ahead of the server, the gap is over 500 events, or the buffer no longer holds the next event. The text of a streaming item is the text so far. A new chat and a resume of another session start a new epoch (8 hex characters) and push a snapshot to every open socket.
- `{"t": "event", "seq", "type": "upsert", "item": {...}}`: the whole item replaces the held one.
- `{"t": "event", "seq", "type": "delta", "id", "text"}`: text appended to the item's `text`.
- `{"t": "event", "seq", "type": "state", "state": {...}}`: the session state fields that changed.
- `{"t": "synced"}`: sent once after the snapshot or after the replayed events, then the live stream follows. A client holds replayed events until it sees `synced`.

There is no `remove` event. `seq` rises by one per event within an epoch. The server keeps the last 1,000 events and applies every delta to its own copy of the item, so a snapshot taken mid-stream carries the text so far. An event at or below the `seq` already sent on a connection is dropped. A connection whose queue passes 5,000 events is closed with 1013 and the client subscribes again.

Items have a `kind` of `user`, `assistant`, `reasoning`, `tool`, `request`, `notice` or `turn`, and stable ids, so replays and reconnects line up (the schema is in PLAN.md). The session state has `state` (`idle`, `starting`, `running`, `waiting` or `error`), `connected`, `model`, `answered_model`, `mode`, `session_id`, `chat_id`, `title`, `slash_commands`, `queued`, `force_stop`, `error`, `refused`, `context`, `billing` and `restart_after_turn` (true while a bypass restart waits for the running turn to end).

Routes, all `POST /api/ws/{slug}/chat/...` with the bearer token like every API route. Each answers with the session state above.

- `send {text, mode, attachments}`: `text` is 1 to 200,000 characters, `mode` is `start` (the default), `queue` or `steer`, and `attachments` has at most 10 names. A bad body is 422. `start` while a turn runs is 409 ("Claude is already working..."), `queue` adds the text to `queued`, and `steer` stops the turn and starts a new one with the text first. 409 also when the message was not sent (a billing finding, a closed chat or a process that did not stop and waits for Force stop). A missing or malformed attachment name is 422. `queued` entries are `{id, text, attachments}`.
- `interrupt {force?}`: Stop. `force: true` kills the process without waiting for the result. The body is optional.
- `new`: closes the session and starts an empty chat in a new epoch. 409 if it can't.
- `retry`: runs the billing check again. When it is clean it clears the error and goes idle without connecting; otherwise 409 with the refusal text.
- `restart`: stops a running turn, drops the process, marks the session for provisioning and, when the chat has a session id, reconnects at once with `resume`, so `created` moves and the toolkit's restart flag clears. With no session id it only drops and the next send connects. 409 with the refusal text when the billing check finds something or the connect fails. Returns the session state.
- `rename {title}`: sets the chat title. Control characters are removed and the ends trimmed; 422 when the result is empty or over 80 characters. The title is written to the chat index under the `chat-index` lock and sent to every open socket in a `state` event.

- `respond {request_id, decision?, answers?, message?}`: answers a pending `question`, `plan` or `ask` request (`ask` is Claude Code's own question in `auto` and `bypassPermissions` mode). `decision` is `allow` or `deny`, `answers` maps each question text to a string or a list of strings, and `message` is the plan's Keep planning text. 404 for an unknown or already answered `request_id`, 409 when Claude is not running, 422 for a body that does not fit the request. Tool approvals from the approvals queue are answered through `POST /api/ws/{slug}/approvals/{rid}`.

- `model {model}`: `opus`, `sonnet` or `haiku` (422 otherwise). Stored and passed on every reconnect; applied at once to a live process.
- `permission-mode {mode}`: `default`, `acceptEdits`, `plan`, `auto` or `bypassPermissions` (422 otherwise). Applied at once to a live process, except `bypassPermissions`, which Claude Code only accepts at start: the process is dropped when idle (or after the running turn) and the next send reconnects in bypass mode. An info notice says so.
- `unqueue {id, send?, steer?}`: removes a queued message (404 when it is not queued). `send: true` starts a turn with it (409 while a turn runs). `steer: true` steers with it as `send` mode `steer` does.
- `attachments?name=`: the file as the raw request body, at most 20 MB (413), or 5 MB for an image (422, the API refuses larger images), stored in `.hivemind/attachments/` with a timestamp prefix and a cleaned name (422 for a bad name, an empty file or a link in the folder). Files older than 30 days are removed on each upload. Returns `{name, path, size, image}`.
- `GET attachments/{name}`: a stored image with its content type and `nosniff`; anything else is 404.

Composer. `chat/Composer.tsx` is the box under the timeline, with `MentionPicker.tsx`, `SlashPicker.tsx`, `Pickers.tsx` (the model chip and the mode wheel) and `QueuedList.tsx` beside it. The toolbar has icon buttons named Attach, Add file (starts an `@` mention) and Commands, then the mode chip and the Send circle. With a subagent picked in the switcher the box is read-only, Send is disabled and Back to Manager returns to the manager and keeps the draft.

- Keys. Enter sends, Shift+Enter adds a line, Up and Down browse the messages sent from this workspace since the app opened (in memory only), Esc stops a running turn when the box is empty, and Esc closes an open picker first. Enter is ignored while an IME composition runs.
- Send while Claude works. The Send circle opens a menu with "Steer (restarts Claude)" and "Queue". Steer stops the turn, restarts Claude with `resume` and sends the text first (`mode: "steer"`); Queue adds it to the list (`mode: "queue"`). The last choice is remembered per workspace until the app closes and is what Enter uses (Queue at first). While idle, Send posts `mode: "queue"`, which starts a turn. Stop (a circle with "esc to interrupt" beside it) posts `interrupt`.
- Queued list. Each queued message shows Send now (`unqueue {id, send: true}`, disabled while a turn runs), Steer now (`unqueue {id, steer: true}`, which stops the running turn and restarts Claude), Edit and Remove (`unqueue {id}`). Edit removes the message from the queue, then puts its text in front of whatever is already in the box (and its files with the box's attachments) and focuses the box. If the removal fails the box stays as it was and a toast gives the reason.
- Pickers. Typing `@` at a word start searches `GET /files/find?q=` after 150 ms and Enter or Tab inserts `@path `. Typing `/` as the first word, or the Commands button, lists `GET /api/claude/ws/{slug}/commands`. `/clear`, `/new` and `/reset` post `new` (with a confirm while a turn runs), `/model` and `/permissions` open the footer pickers, `/plan` sets plan mode, and `/config`, `/login`, `/logout`, `/doctor`, `/terminal-setup`, `/vim` and other dialog-only commands show a toast "needs Claude Code's own terminal" with an Open shell button (`terminal:new-shell`). Other commands are sent as text. The Add file button starts an `@` mention.
- Pickers. The model chip in the header (Opus, Sonnet, Haiku) posts `model`, and the mode chip in the composer opens a wheel (a radiogroup named Permission mode: Default, Accept edits, Plan, Auto, Bypass) that posts `permission-mode` when you pick one. Arrow keys, Home, End and the mouse wheel move through the wheel, Escape closes it. Choosing Auto or Bypass first opens a confirm dialog with "Claude Code decides on its own in this mode, and Hivemind will not block or ask. Events are still logged. Stop still works."; Bypass on a connected chat adds "Claude restarts to enter bypass mode.". The model menu opens downward and both return focus to their button.
- Attachments. Attach, drag and drop, and paste upload images, PDFs and text files through `POST chat/attachments?name=` and show a chip with a Remove button; at most 10. `send` carries the stored names in `attachments`. A text file of 200 KB or less that is dropped or picked is pasted into the box as a fenced block instead. A file over 20 MB (5 MB for an image) or of another type is refused with a toast. A message needs text, so Send stays disabled until the box has some. An image chip shows a thumbnail, loaded through `GET chat/attachments/{name}` into an object URL that is revoked when the chip goes away; if the fetch fails the chip keeps its name only. Clicking a thumbnail opens the image at full size in a modal whose image has the file name as its alt text, and closing it returns focus to the thumbnail. A sent message shows its images the same way under the text, and its other files by name.
- Drafts. The unsent text and the attachment names of each workspace are kept in `chat/drafts.ts`, a zustand store saved in `localStorage` under `hivemind-chat-drafts` (not in the app store, so the app store has no migration). A draft is restored when the chat mounts and cleared when a message is sent; a failed send puts it back. Saved drafts are cut to 20,000 characters, the 30 most recently changed workspaces are kept, and a damaged entry is ignored on load. Only attachment names are saved, so a restored chip shows the stored file name without its timestamp.
- Copy. Each finished assistant reply has a Copy reply button, revealed on hover and on keyboard focus, that copies the raw markdown with `navigator.clipboard.writeText`. A fenced code block has its own Copy code button that copies only the code (`rows/MarkdownBlock.tsx` adds it; the shared Markdown component is unchanged). Both announce "Copied" in the chat's polite live region, and a missing clipboard gives a toast.

`resume` is in PLAN.md 6.2b as a later slice (S6.4). It does not exist yet, so `terminal:resume` posts to a route that answers 404 until then.

Routing to the manager. The manager runs only in the chat, and Desktop never starts a manager terminal. `server/chat_api.py` has `manager_target(app, slug)`, which returns the workspace's chat session (created on first use, with no process), and `manager_ready(app, slug)`, which is true unless the loaded chat is refused and never loads one; `chat_sync(app, slug, root)` is the same lookup for code that runs in a worker thread. Every server caller that used to type into the manager terminal goes through them: the autopilot driver and its state and start routes, the Gelato gate and send, the usage-limit resumer (its Esc becomes Stop while a turn runs and does nothing when idle, and `poke_all` visits the slugs of the loaded chats), the toolkit's restart flag (the chat's connect time), and the app update's busy check (chats that are starting, running or waiting, or whose state file says `busy`). A caller treats `ChatRefused` and `ChatError` as "not sent". The `terminal` key in the autopilot, Gelato and resume state answers is `manager_ready`. `terms.manager_for` is used only by the unused manager terminal code in `server/terms.py` and `server/terms_api.py`.

Bus events in `terminal/TerminalPanel.tsx`: `terminal:send` with `submit` posts `send` with mode `queue`; without `submit` it appends the text to the workspace draft (a space between it and existing text) and focuses the composer. `terminal:focus` shows the Claude section and focuses the composer. `terminal:restart` posts `new` when `fresh` is true and `restart` when it is false, asking first while a turn runs. `terminal:resume {sessionId}` posts `resume`, asking first while a turn runs. `terminal:chats` opens the Chats dialog. `terminal:attach` with a manager info is ignored. Remote Control is gone from the palette, Settings and the app store, because the chat cannot start it; an old saved `remoteControl` value is dropped on load.

Header. `chat/ChatHeader.tsx` sits above the chat in `TerminalPanel` as one row. It shows the chat title (`New chat` while it has none) and a line under it with the status dot and word (a word and a symbol, never color alone), the workspace and branch, and the number of queued messages. On the right are the context ring, the model chip, the ghost icon buttons Chats (`terminal:chats`) and New chat (`terminal:restart` with `fresh: true`), the session panel toggle (`aria-pressed`, hidden while the chat is docked beside another page) and a More menu. The ring shows `N% context left` from the latest message against the window size from the chat's usage file, or 200k until Claude reports one; at 83 percent it takes the warning tone and adds `· almost full`. Clicking it opens the Usage popover, a non-modal dialog with the Context meter (`! near the limit` at 83 percent) and `UsageDetails`; Escape or a second click closes it and focus returns to the ring. The More menu has Rename chat, Restart Claude, Show changes or Hide changes (the Changes panel), Show shells (N) or Hide shells, and, when the Claude section sits beside a page, Panel on the right, Panel at the bottom, Maximize panel and Hide panel. Rename opens a dialog with one text field (1 to 80 characters after control characters are removed), posts `rename`, shows the server's reason in the dialog when it fails, and returns focus to the More button.

Banners. `chat/BannerStack.tsx` sits above the composer and shows these in order: the error banner (the refused text, the error or a default, with Retry and, when the server offers it, Force stop), the billing banner, the usage-limit banner while a continue is scheduled ("Usage limit reached. Claude continues at <time>." with a Cancel button that posts `resume/cancel`) and the restart notice ("Claude restarts after this turn to switch to <mode> mode." while `restart_after_turn` is set). Each has a word and a symbol; the error is `role="alert"` and the rest are `role="status"`. At most three show and the rest sit behind an `N more` button. A failed send keeps its own alert directly above the banner stack.

## How data stays live

The UI subscribes to the open workspace on `/api/stream`. The hub watches `.hivemind/` and the approval queue, maps changed files to topics (`tasks`, `events`, `approvals` and so on), and the UI invalidates only the react-query keys for those topics (`lib/queries.ts`, `TOPIC_KEYS`). Overview and agents also refresh every few seconds so ages and "working" states stay current.

While a window is subscribed, the hub touches the approval heartbeat, so Claude's approval requests come to the desktop app instead of Claude's own prompt.

## Add a view

1. Write `desktop/src/views/MyView.tsx`. Start with PageHeader (it renders the h1 that takes focus), use EmptyState, LoadState and the spacing tokens, and give it at most one primary button.
2. Add it to `VIEWS` in `views/registry.ts` (title, section, shortcut, description) and to the map in `views/ViewHost.tsx`.
3. Add its id to `VIEW_IDS` in `store.ts` and to `VIEWS` in `src/hivemind/desktop.py`; `tests/test_desktop_launcher.py` keeps the two equal.
4. Add its API fixtures to `src/test/fixtures.ts` and a line to `EXPECT` in `src/test/views.test.tsx`. `a11y.test.tsx` runs axe over every registry view, and the view must pass with no `KNOWN` entry.

The sidebar (through `NAV` in the same file), the CommandBar and the Ctrl+number shortcuts pick it up from the registry. A new view that needs its own sidebar row also needs an entry in `NAV`.

## Add an endpoint

1. Add a route in the right router under `src/hivemind/server/`. Validate every name that reaches git or gh (`gitclient.ref_ok`, `SHA_RE`, `ghclient.BRANCH_RE`), and keep paths inside the workspace (`dev_api._inside`).
2. Raise `HTTPException(409, message)` for refusals; the UI shows the message in a toast.
3. Test it with FastAPI's `TestClient` (see `tests/test_server*.py`). The fake `gh` in `tests/fixtures/fake_gh.py` records its arguments when `FAKE_GH_LOG` is set.
4. Add a hook or call in `desktop/src/lib/` and use `run()` from `lib/toast.ts` for actions so success and errors show the same way everywhere.
5. gh bodies (create, edit, comment, review) go through `--body-file -` and the `stdin` argument of `ghclient.gh`, never on the command line. They are sent as UTF-8 bytes so Windows text mode cannot turn LF into CRLF.
6. A route that pushes, fetches, pulls or lets gh touch the local repository takes `gitclient.network_lock(root)`. The lock is not re-entrant, so helpers never take it. A held lock raises `gitclient.Busy`, and the app-level handler in `server/app.py` answers 409, so a route does not map it and cannot answer 500.
7. Server pushes go through `gitclient.push_branch` (explicit `refs/heads/<b>:refs/heads/<b>` refspec, no `force`), never plain `git push` and never `gitclient.push`, which is for the frozen TUI.

Watch the route order: a path with a parameter, such as `/git/{op}`, matches before a later literal route like `/git/branch` and answers 422. Use a distinct prefix (`/git/remote/{op}`).

## Tests

```
uv run hm-dev check          # Python suites, plus desktop typecheck and UI tests when desktop/node_modules exists
cd desktop && pnpm test      # UI render tests only
cd desktop/src-tauri && cargo check
```

`tests/test_server_process.py` starts a real `hm serve` the way the app does. It guards against a Windows hang: a child process that inherits a pipe another thread is reading can block, so `hm serve` points its stdin at NUL after reading the token and watches the app's process id instead of stdin.
