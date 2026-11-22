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
    components/          shell pieces: title bar, activity bar, status bar, palette, dialogs, diff view
    terminal/            xterm.js panel for Claude and shells
    views/               one file per activity bar view; views/scm/ holds source control and GitHub parts
    lib/                 api client, live stream, react-query hooks, commands, shortcuts, toasts
    styles/              design tokens (dark and light) and base styles
    test/                vitest render tests and API fixtures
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
src/hivemind/actions.py  user actions shared by the TUI and the server (move, approve, request changes, stop)
src/hivemind/desktop.py  `hm desktop`
```

## Resizable panels and cut-off text

`components/SplitView.tsx` wraps a list and its details in a draggable divider. Give each one an `id`; the width is saved in the `widths` part of the `hivemind.app` store. Arrow keys move the divider, Home or a double-click resets it, and Settings or the palette resets all of them.

`components/OverflowTip.tsx` is mounted once in the workbench. It shows the full text next to the pointer for any element that is clipped with `text-overflow: ellipsis` or a line clamp, and it takes over that element's `title` while the tip is up. Settings can turn it off.

## Sounds and toasts

The desktop app plays `assets/ApprovalSoundeffect.mp3` when an approval needs you and `assets/PromptFinishedSoundeffect.mp3` when Claude finishes answering (the Stop event). Both can be turned off in Settings, each has a Test button, and the palette has toggles. The browser only plays audio after the first click or key press in the window. Toasts, including "Approved", appear at the bottom left so they stay off the terminal.

## Themes and fonts

Settings has a Colour theme select next to Theme. Theme still picks dark, light or follow system; Colour theme picks the palette. Hivemind is the default and is the plain `tokens.css` look. The other 36 are palettes from OpenCode (MIT; the licence text is under Third-party notices in Settings, from `THIRD_PARTY_NOTICES.md`). The palette is saved as `themeId` in the `hivemind.app` store, and an unknown id falls back to Hivemind. The palette has a `Theme: <name>` command for each one, in the Appearance group.

How it works:

- `lib/themes/opencode/` holds a copy of OpenCode's resolver (`color.ts`, `resolve.ts`, `types.ts`) and the 36 theme files in `themes/*.json`. They are bundled with `import.meta.glob`, so there is no network call and no user theme folder.
- `lib/themes/catalog.ts` maps each resolved OpenCode token onto Hivemind's tokens: the backgrounds, surfaces, borders, text colours, accent, the four status colours and their soft variants, `--term-bg`, `--shadow`, the `--honey*` accent family, `--diff-add-text` and `--diff-del-text`, the 16 `--ansi-*` colours and `--syntax-*`. Semi-transparent colours are blended over `--bg` so every variable is an opaque hex colour.
- `applyTheme(id, dark)` removes the variables it set before, then sets the new ones as inline styles on `<html>`. Hivemind sets none, so the stylesheet wins. `useTheme()` in `components/Workbench.tsx` calls it when the choice or the dark or light setting changes, including when the system setting flips under Follow system. The variables are cached in `localStorage` (`hivemind.theme-vars`) and `applyCachedTheme()` applies them before the first render, so a restart doesn't flash the default colours.
- The terminal reads its colours from the variables. `terminal/XTermView.tsx` builds the xterm theme from `--term-bg`, `--text`, `--accent` and the `--ansi-*` set, and rebuilds it when `data-theme` or the inline style on `<html>` changes. `components/DiffView.css` takes its add and delete colours from `--success-soft`, `--danger-soft`, `--diff-add-text` and `--diff-del-text`, so diffs follow the palette too. `tokens.css` defines the two diff text colours for the Hivemind theme.
- Some themes override single tokens, and one (oc-2) had overrides that point at variables only OpenCode's newer resolver defines. `catalog.ts` falls back to the same token resolved without overrides when a reference doesn't resolve.
- A test (`src/test/themes.test.ts`) checks that `--text` on `--bg` is at least 4.5:1 in every theme, dark and light. None failed. The lowest ratio was 9.67 (Solarized light), and the test has no exceptions.

Fonts: Settings has Interface font and Code font text inputs, each with a Default button. They are saved as `uiFont` and `codeFont` (at most 200 characters) and `useTheme()` sets `--font-ui` and `--font-mono` on `<html>`, or removes them when the input is empty. The code font also reaches diffs and the terminal, which re-reads `--font-mono` when the style on `<html>` changes. Any font name works as long as it is installed on the computer; an unknown name falls back through the list you typed.

Reduced motion: `styles/base.css` has a `prefers-reduced-motion: reduce` block that cuts animation and transition durations to 0.01 ms, stops animations after one iteration and turns off smooth scrolling. It follows the operating system setting (on Windows, Settings, Accessibility, Visual effects, Animation effects). There is no switch in Hivemind.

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

- Workflows: Plan feature (BMAD) (asks for a feature description first, and notes under the buttons that Claude plays the roles itself when the BMAD row is not ready), Build next task, Senior PR review and Ship PR. Each button emits `terminal:send` with `submit: true`, which types the prompt into the Claude tab and presses Enter. The same four are palette commands in the Build group, with Turn Autopilot on or off and Open tools.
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
4. Restart to update. When the build finishes the button reads `Restart to update`. The dialog names the workspaces where Claude is working (`busy`, read from each live manager terminal's `.hivemind/chat/<term>.json`) and warns that a running turn stops. Confirming posts `{mode: "install"}`, which runs `--no-build`: close the app, run the installer, write `desktop-build.json`, reopen. The server answers 409 "There is no finished build to install." unless `update.json` says `built`. The dialog doesn't mention Keep Claude running yet; `keep_claude: true` in the request body is refused with 422 until that exists.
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

Auto-approve approves every Hivemind approval prompt and every Claude Code permission prompt through the hook until a time limit passes. It is global: one switch covers every workspace, and it stays on after you close Hivemind. It approves pushes, installs, network commands and edits to settings and secret files too. Only hard blocks (policy denials such as the permission-bypass block) still apply.

Turn it on in Security, under Auto-approve, with Turn on. A small dialog in `SecurityView.tsx` asks for hours (0.25 to 72, default 1), shows the time it will run until and the warning that nothing is asked in the meantime, and shows the server's 422 text if the value is refused. It is its own modal because the shared `prompt()` dialog has no default value and no place for the server's error. Turn off appears while it is on. The section shows `● Off`, `⚠ On until <time>` or `? Status unknown` when the fetch fails. While it is on, the status bar shows the chip `⚠ Auto-approve until <time>`, and a click opens Security.

The routes are `GET /api/approvals/auto` (`{on, until}`) and `POST /api/approvals/auto` (`{on, hours}`, `hours` from 0.25 to 72, extra fields refused). Posting while it is on starts a new full window from now. `hm auto-approve on --hours N` (default 12, maximum 72), `off` and `status` do the same from a terminal.

The flag is `~/.hivemind/auto-approve.json`, `{"until": <epoch seconds>, "set": <epoch seconds>}`. The cap is enforced when the file is read, not when it is written. `approvals.auto_until()` returns 0 (off) unless `until` is a finite number in the future and at most 72 hours plus a minute away. When `set` is present it must be a finite number that is not in the future and at most 72 hours plus a minute before `until`. A file over 4 KB, a non-number, an infinite or huge value, and a clock set back past the moment it was turned on all read as off.

Always allowed. Security also has an Always allowed section for the open workspace. It lists the actions you approved with an always button, as `<tool> · <detail>` (the server cuts the detail to 300 characters, and the tooltip has the full length). Remove asks `Stop always allowing this? Hivemind asks again next time.` and deletes the rule. `GET /api/ws/{slug}/approvals/always` and `DELETE /api/ws/{slug}/approvals/always/{rule_id}` serve it. A rule's id is the first 16 hex characters of the SHA-256 of its stored `<tool>\n<detail>` text. Rules are added and removed under `approvals/always.lock`. If the lock is busy or the disk write fails when you answer an approval with always, the approval is still answered and the reply says `Approved this time. The Always rule was not saved; choose Always again next time.`

### Mod mode

`hm trust on` puts a workspace in mod mode: the hook records every call and blocks nothing, so agents there can edit Hivemind itself. Agents in a trusted workspace still cannot change auto-approve, mod mode or saved approvals. The hook denies, also in mod mode, a write to the auto-approve flag, `trusted.json` or anything under the `approvals/` folder, and `hm trust on` or `hm auto-approve on` run by an agent. The reason is `Only the user changes mod mode, auto-approve and saved approvals, in the Hivemind window or their own terminal.` (`trust.CONTROL_ONLY`, also `policy.CONTROL_LOCKED`). `hm trust off` and `hm auto-approve off` stay allowed. The check covers file tools and shell commands, including Windows path spellings, 8.3 short names, `~` and `$HOME` shortcuts, `cd` into the home folder first, command variables, backticks and the `hivemind` Python API. Free text in `hm task log N "..."` that only names these files is allowed.

Limit: the hook sees only the command text. A script an agent runs (`python x.py`, `node`, an npm script) can still write the control files, because the path is built inside the running process. For auto-approve, the 72-hour bound in `auto_until()` is the real limit on what a written file can do. `trusted.json` and the saved approvals have no such bound. The lock does not stop agents from reaching these files.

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

## Chat view

The Claude tab opens on a chat view (`terminal/ChatView.tsx`) instead of the terminal. Claude itself still runs as the interactive `claude` CLI in the same pseudo-terminal. The chat reads that session's transcript file and types what you send into the terminal, so everything Claude Code does (slash commands, `/model`, `/compact`, plan mode, resume, the Chats dialog, the usage bar) works as before. Hivemind never starts `claude -p` for this. Shell tabs have no chat.

What it shows:

- Your messages as right-aligned bubbles and Claude's replies as left-aligned bubbles, rendered as Markdown. Every code block has a Copy button (it shows on hover and keyboard focus, and the label reads `Copied` for 1.5 seconds). It copies the code only. Fenced blocks with a known language are highlighted with highlight.js (15 languages: bash, css, diff, go, ini, JavaScript, JSON, Markdown, PowerShell, Python, Rust, SQL, TypeScript, HTML or XML, and YAML). A block over 50,000 characters or with an unknown language stays plain. The colours come from the `--syntax-*` variables, so they follow the colour theme.
- One row per tool call with a status word and symbol (`… running`, `✓ done`, `✕ error`, `⊘ denied`, `■ stopped`), the tool name and a short detail. Clicking the row opens the input, the output and, for Edit, MultiEdit and Write, the diff. Output longer than 20 lines shows the first 20 with a `Show all (N lines)` button, which then reads `Show less`.
- Centered notices for slash commands (`Ran /cost`), `Stopped.`, `Conversation compacted.`, API errors and local command output.
- A `● Working · <current tool> · <time>` row while Claude is busy. Its timer ticks once a second and only while busy.
- A `Sending…` bubble for each message you send, which is replaced when the message shows up in the transcript. After 30 seconds without a match it reads `Not in the transcript yet. Check the Terminal tab.`
- A `Jump to latest` button when you have scrolled up. The list otherwise sticks to the bottom.

Chat, Terminal and Preview switch. For the Claude tab the header has a Chat, Terminal and Preview switch. Chat is the default. The Chat and Terminal choice is saved in the app store (`claudeView`) and applies to the manager tab on every workspace. Preview is not saved (see Preview). The palette commands `Show Claude chat` and `Show Claude terminal` do the same. The terminal stays mounted while the chat shows, so its output, replay and size keep up, and switching back to Terminal shows the live session. The chat reloads its recent items each time you switch back to it.

Composer. Enter sends and Shift+Enter adds a new line (Enter does nothing while an input method is composing). The box grows to 12 lines. A message of up to 1,000,000 characters can be sent; longer text shows an error and stays in the box. Plain text goes in as a bracketed paste followed by Enter. A single line that starts with `/` or `!` is typed as keystrokes followed by Enter, so slash commands and shell commands run instead of being pasted. A multi-line message that starts with `/` or `!` is sent as a paste. Stop sends Esc to Claude and shows only while Claude is busy. While Claude works, a new message is queued by Claude Code, and its `Sending…` bubble stays until it appears in the transcript.

@ picker. Typing `@` at the cursor, at the start of the text or after whitespace, opens a list of files in the workspace (`terminal/MentionPicker.tsx`). The text after the `@` is the search, sent to `GET /api/ws/{slug}/files/find` 150 ms after you stop typing. Up and Down move through the list, Enter or Tab inserts `@path ` and Esc closes the list without inserting anything. Clicking a result also inserts it. While the list is open, Enter picks a file instead of sending. The Add file button puts an `@` at the cursor to open the same list. The list says `Type to search this workspace's files.` with nothing typed after the `@`, and otherwise `Searching…`, `No files match.` or `Could not search files.` when it has no results. The path is typed into the message and Claude Code reads it as it does in the terminal.

Slash picker. Typing `/` at the start of the text, with no space after it, opens a list of Claude Code's commands and skills (`terminal/SlashPicker.tsx`, data from `GET /api/claude/ws/{slug}/commands`, fetched when the list opens). The text after the `/` filters it: names that start with the text come first, then names that contain it. Up and Down move through the list, Enter or Tab inserts `/<name> ` and Esc closes it. Enter on a name that is already typed in full sends the message instead. The Commands button next to Add file opens the same list at any cursor position, and picking a command there inserts it at the cursor. The @ picker takes priority when both could open. The built-in names come from `src/hivemind/slash.py` and are fixed to one Claude Code version (see docs/decisions.md).

Prompt history and drafts. Up in the composer, with the cursor on the first line and nothing selected, recalls the previous message you sent in this workspace, and Up again goes further back. Down goes forward and, after the newest one, restores what you had typed before browsing. Esc during browsing restores it too. Each workspace keeps its last 50 sent messages, each cut to 20,000 characters, and a message is added only after it was sent and only when it differs from the previous one. The text in the composer is saved as a draft per workspace 300 ms after the last change (up to 200,000 characters) and is cleared when you send. Closing the chat or the tab inside that 300 ms loses the last keystrokes. History and drafts live in the app store (browser local storage), so they stay on this machine and survive a restart.

Shell mode. A message that starts with `!` is a shell command: it is typed into Claude Code, which runs it in its own shell mode. The chat shows the command as a right-aligned message `! <command>` and its output as an Output notice (or an error notice when the command printed only to stderr), cut to 2,000 characters. There is no `Sending…` bubble for these messages, the same as for slash commands. Hivemind does not run the command itself.

Find in chat. The Find button above the conversation, Ctrl+F while the chat has focus, and the palette command `Find in Claude chat` open a search box. It matches case-insensitively against message text and tool names and details in the items the chat has loaded, so load earlier messages first to search further back. Enter goes to the next match, Shift+Enter to the previous one, and the counter reads `N of M` or `No matches`. The match is highlighted and scrolled into view, and Esc closes the box. A match inside a grouped run opens the run, and a match inside a folded message shows it in full.

Prompts menu. The Prompts button next to Find lists your messages in the loaded chat, newest first, each cut to 80 characters. Clicking one scrolls to it.

Quote. Selecting text inside one of Claude's replies shows a Quote button next to the selection. It puts the selected text in the composer as a Markdown quote (each line starts with `> `, followed by a blank line) and clears the selection. Nothing is sent.

Folding and grouping. A message of yours longer than 12 lines shows its first lines with a Show more button, which then reads Show less. Three or more finished (`✓ done`) tool rows in a row, with no diff, no test card and no created file, collapse into one row, `✓ N tool calls (Read, Grep)`, which opens to the individual rows. AskUserQuestion and ExitPlanMode rows are never grouped. Running, errored, denied and stopped rows, edits and test runs stay on their own.

File paths. A path written as inline code in a reply, for example `src/app.py` or `docs/a.md:12`, is a link: clicking it, or pressing Enter or Space on it, opens the file in the Files section (the line number after the colon is passed along). Paths inside code blocks and in plain text are not linked. A relative path is read from the workspace root, and an absolute path must be inside the workspace, otherwise a toast reads `That file is outside this workspace.` The same links work in the questions and the plan that AskUserQuestion and ExitPlanMode rows show. The Files tree does not expand to the opened file.

Attachments. Drop files on the composer, paste them, or press Attach to pick them. Each file goes one of three ways:

- Images (PNG, JPEG, GIF, WebP) and PDFs are uploaded.
- A text or code file up to 200 KB is added to the message as a fenced block headed by its name. At most 20 files per drop are added this way.
- A text or code file over 200 KB is uploaded.

An upload saves the file under `.hivemind/attachments/` in the workspace, named `<date>-<time>-<name>` (a clash adds `-2`, `-3` and so on), and appends `@.hivemind/attachments/<file> ` to the message. Claude Code reads the file from that path. The Attach button reads `Uploading…` and is disabled while an upload runs. A failed upload shows a toast (`Couldn't attach <name>`) and inserts nothing. Anything that is not an image, a PDF or a text file, and anything over 20 MB, is refused with a toast that says `Only images, PDFs and text files can be added.` and lists the names.

What the server accepts and refuses (`POST /api/ws/{slug}/chat/attachments?name=<name>`, with the file as the request body):

- The name must end in an allowed extension: PNG, JPG, JPEG, GIF, WebP, PDF or one of the text extensions in `filekinds.TEXT_EXTS`. Otherwise the answer is 422, `Hivemind can attach images, PDFs and text files.`
- Characters other than letters, digits, `.`, `_` and `-` in the name become `-`, a leading dot is dropped and the name is cut to 80 characters.
- A file over 20 MB is 413 (`That file is larger than 20 MB.`), checked from `Content-Length` and again while the body streams. An empty file is 422 (`That file is empty.`).
- If `.hivemind/attachments` is a link or resolves anywhere else, the answer is 409 (`Hivemind will not save attachments through a link.`).
- Every upload first deletes files in that folder whose modification time is over 30 days old. Nothing else deletes attachments, so a workspace you stop using keeps its last files.
- The response is `{ok, path, size}`, with `path` relative to the workspace.

Waiting and unavailable. The chat knows which transcript belongs to the tab from the Claude Code hooks, which write `.hivemind/chat/<terminal>.json`. Until the first hook arrives it shows `Waiting for Claude to start…`. After 15 seconds it adds `Hivemind has not heard from this Claude session yet. The chat fills in once Claude starts; the Terminal tab shows it now.` and a Show terminal button. The chat shows `unavailable` with a Show terminal button when the transcript path is outside Claude's projects folder (`The transcript is outside Claude's projects folder, so Hivemind will not read it.`), when the file is missing (`The transcript file is missing.`) or when the tab is not a Claude session (`This tab is not a Claude session.`). The server opens a transcript only when its path is inside `~/.claude/projects` (or `CLAUDE_CONFIG_DIR`) and its name is a session id with `.jsonl`.

Approval cards. When Claude asks Hivemind to approve a tool call (push, install, network command and so on) and the chat is on screen, the request shows as a card at the bottom of the chat instead of the popup over the window. The card shows the same details as the popup. Only requests from this chat's own Claude session appear (matched by the first 8 characters of its session id), and subagent approvals of that session show here too. The buttons are:

- Deny.
- Approve.
- An always button whose label names the action (the same wording as the popup), which approves now and every time that exact action comes up again.

Rules for cards:

- One card shows at a time. When more are waiting, the title adds `(N more waiting)`, and the next one appears after you answer the first.
- The buttons are disabled for the first second after a card appears, and while an answer is on its way, so a stray click cannot answer it.
- Cards are answered with the mouse only. They take no focus and no keyboard shortcut, so typing in the composer never answers one.
- A card claims its approvals, so the popup stays away from them. When the chat is hidden (Terminal view, another tab or another workspace), the card goes away, the popup takes over and its sound and notification work as before.
- If a card closes without you answering (answered elsewhere, or it timed out and went back to Claude's own prompt), a toast says so.
- While a card is pending, the `⚠ Claude is asking something in the terminal.` banner for a `permission_prompt` is hidden and the composer stays enabled. Any other attention state still shows the banner and locks the composer.
- The Review tab lists every pending approval, so you can answer there if a card or the popup is out of reach.

Changes. A collapsible Changes panel sits above the conversation, headed `Changes loaded in this chat (N files)`. It lists the files Claude edited or created in the part of the transcript the chat has loaded, newest edit first within each file, one diff per hunk. Edits that were denied, ended in an error or are still running are not listed. If the transcript line for an edit was shortened, the panel says `Some changes are not shown.` Clicking an edit's row in the conversation opens the panel at that edit.

Comments. Hovering a diff line in the panel shows a plus button. It asks `Comment on line <n>`, puts ``In <file> around line <n> (`<line text, first 120 characters>`): <comment>`` in the composer and switches to the chat. Nothing is sent until you press Enter. A line with no number (such as `\ No newline at end of file`) has no button. The panel's diffs follow the Side by side or Unified choice (see Source control and pull requests).

Each hunk has two buttons:

- Accept marks the hunk `✓ accepted` in the app. It is a mark and nothing else: it does not stage the hunk, run git or touch the file, and the mark is forgotten when you close the app. Source control is where you stage.
- Reject undoes that one hunk. Hivemind asks first (`Undo this change in <file>?`), and when Claude is still working the question adds a warning that undoing now may clash with Claude's next edit. After the undo the hunk shows `↩ undone`, a toast names the file, and its `Tell Claude` button puts `I undid your change in <file> around line <n>.` in the composer so Claude knows. The button is disabled while the request runs, and a double click sends one request.

What Reject does and does not do:

- It reverses only that hunk, in the file on disk. The rest of the file is left as it is, including your own edits elsewhere.
- Undo works in reverse order. After Claude edits a file twice in the same area, undo the later edit first. Undoing the earlier edit while the later one still covers the same lines is refused, because the lines no longer match what the earlier edit left. The refusal reads `The file changed after Claude's edit, so this change no longer matches. Ask Claude to undo it.`
- A hunk that was already undone is refused, and its Reject button is gone.
- A file Claude created (a Write to a new path) shows `New file` and has no Reject. Hivemind does not delete files.
- A file that changed since Claude's edit (you edited the same lines, or another tool did) is refused and nothing is written. The same applies if the file changed between the check and the write.
- Paths outside the workspace, Hivemind's own folders, git's folders and media files are refused. Binary files, files that are not UTF-8 and files over the editor size limit are refused too.
- Line endings are kept. A CRLF file stays CRLF, and a file with no final newline gets that state back.

Test cards. When a Bash or PowerShell call runs a known test command (pytest, vitest, jest, mocha, npm, pnpm, yarn or bun test, cargo test, go test, `hm-dev check`) and prints a summary Hivemind can read, its tool row also shows a card: `✓ Tests passed` or `✕ Tests failed` with the summary line, the counts (passed, failed, errors, skipped) and up to 5 failing tests with file and line, then `+N more`. A run with errors but no failures counts as failed. Rerun sends the message `Run the tests again with: <command>` to Claude through the composer, as if you had typed it, so it shows as a normal message and Claude runs the command. Hivemind does not run the tests itself. Rerun is disabled while Claude is waiting on a prompt in the terminal, and the command is cut to 1,000 characters.

What still needs the Terminal tab:

- Claude Code's own prompts: AskUserQuestion, plan approval, trust dialogs, and a permission prompt Claude Code shows itself (for example when an approval times out or the request is too large for Hivemind's popup). The chat cannot answer these. While one is open, a banner reads `⚠ Claude is asking something in the terminal.` with an Open terminal button. The banner clears when newer transcript lines arrive. The AskUserQuestion and ExitPlanMode tool rows also show what Claude asked: the questions with their options, or the plan, as read-only Markdown. While the call is still running the row has an Answer in terminal button that switches to the Terminal view. If the input cannot be read, the row shows it as plain text.
- Approvals while the chat is hidden. Cards only show while the chat is on screen (see Approval cards). When the Terminal view or another tab is showing, the approval popup takes over. A denied call shows as `⊘ denied` in its tool row.

Limits:

- Replies appear one content block at a time, not word by word. Claude Code writes each block to the transcript when it is complete, so a long answer shows up all at once after the working row.
- The transcript format is internal to Claude Code and changes between versions. `chatlog.py` skips lines it does not recognize, so a Claude Code update can leave the chat showing less than Claude did until the parser is adjusted. The Terminal tab always shows everything.
- The chat loads the last 4 MB of the transcript, at most the newest 500 items. A `Load earlier messages` button at the top of the list reads the previous chunk (up to 4 MB and 500 items before the oldest loaded one) and keeps your scroll position. It reads `Loading earlier messages…` while it runs and goes away when the start of the transcript is reached. Text over 100,000 characters is cut and marked `Shortened for display.`, and a single transcript line over 8 MB is skipped with a notice.
- The transcript file can lag behind what Claude is doing, so an item can appear a moment after the terminal shows it.

How it works:

- `server/terms.py` gives the manager terminal `HIVEMIND_TERM_ID`. `hivemind-hook` writes `.hivemind/chat/<terminal>.json` (session id, transcript path, `busy`, `attention`) on session start, prompt submit, stop and notification events. Agents cannot write that folder.
- `WS /api/terminals/{sid}/chat` (`server/chat_api.py`) sends `state`, `reset`, `items` and `earlier` messages and uses the same token and close codes as the terminal socket, plus 4409 for a tab that is not a manager. It watches the state folder and the transcript with `watchfiles`, so there is no polling. Items are upserted by id on the client, which is how a tool row changes from `… running` to `✓ done`. The client can send `{"t":"earlier","before":<byte offset>}`. The reply is `{"t":"earlier","items","more","before"}`, and the client puts those items in front of the ones it has. A `before` that is not a non-negative integer is ignored.
- `find_files` in `src/hivemind/search.py` backs `GET /api/ws/{slug}/files/find?q=&limit=` in `server/dev_api.py` (`q` 1 to 200 characters, `limit` 1 to 100 and 50 by default). It matches case-insensitively and ranks a file name that contains the text first, then a path that contains it, then a path that holds the characters in order, with shorter paths first. It skips the folders in `SKIP_DIRS` (`.git`, `.hivemind`, `node_modules` and similar) and blocked files. It uses ripgrep when installed and a built-in walk otherwise. It lists the tree on every query with no cache and stops at 50,000 paths, in which case the response has `truncated: true`. The picker does not show that flag.
- `src/hivemind/chatlog.py` turns transcript lines into `ChatItem` objects, and `lib/chat.ts` mirrors them in TypeScript. The Markdown copy buttons come from the `copy` prop on `components/Markdown.tsx`.
- Input goes through the existing `POST /api/terminals/{sid}/input` route.

## Preview

The Preview button in the Claude tab's Chat, Terminal and Preview switch shows a running dev server (`terminal/PreviewTab.tsx`, only for the manager tab). It lists the workspace's running shells that Hivemind classified as a dev server or an API server (the same shells as the Team view). With more than one it shows a Dev server selector, and it uses the first when none is chosen.

The page finds the address by reading the shell's output and taking the last `http://` or `https://` address on `localhost`, `127.0.0.1`, `[::1]` or `0.0.0.0` with a port (`devUrl` in `lib/chat.ts`). Colour codes are removed first, trailing punctuation is trimmed, and `0.0.0.0` becomes `localhost`. An address whose parsed host is not one of those three is refused. Until an address appears the row reads `Waiting for the server to print its address…`. With no running server the page reads `No dev server is running. Ask Claude to start one, and it shows up here.`

The row has Open in browser, Copy URL, Reload, Logs and Stop server. Logs swaps the page for the shell's output panel. Stop server ends the shell and every process it started, with the same confirmation as the Team view. Only `localhost` and `127.0.0.1` addresses are embedded, in an `iframe` with `sandbox="allow-scripts allow-forms allow-same-origin"`. For any other address (`[::1]`) the page says `This address can't be shown here. Use Open in browser.`

The embed needs `frame-src` in `src-tauri/tauri.conf.json` to allow it, and it reads `blob: http://localhost:* http://127.0.0.1:*`. `docs/decisions.md` records why that is safe and one case that was not tested. Choosing Chat or Terminal, a palette view command or the terminal focus event leaves Preview, and the iframe reloads when you come back.

## Usage bar under the Claude tab

`terminal/UsageBar.tsx` renders a slim bar at the bottom of `TerminalPanel` when the active tab is the manager's Claude tab, and nothing on shell tabs. It shows, left to right: the model, Context with a small meter, `5h` and `Week` with the time until reset, `Session ~$x.xx`, and how long ago the data arrived. An item is left out when Claude Code doesn't send its field (the limits only exist for Pro, Max and Ultra plans and only after the first reply, and `used_percentage` can be null early in a session). A limit window whose reset time has passed is hidden. At 80% an item reads `! high` and turns the warning color, at 100% it reads `! limit reached`. The age reads `updated just now`, `updated 5m ago` and so on, with ` (old)` and the warning color after 30 minutes. An exited Claude tab keeps its last data.

Clicking the bar opens the same lines the tooltip holds: model and effort, context tokens, the reset times of both limits, the cost estimate (at API list prices, estimated by Claude Code, not billed per token on a subscription) with run time and lines changed, and the Claude Code version. With no data the bar says "Usage shows here after Claude's status line runs", and its tooltip lists the reasons it can stay empty: the folder isn't trusted in Claude yet, `disableAllHooks` is on, or the organization manages the status line.

How it works:

- `server/terms.py` `manager_argv` adds `--settings {"statusLine":{"type":"command","command":"hivemind-hook statusline"}}` to the Claude command line, and the manager's terminal gets `HIVEMIND_TERM_ID=<terminal id>` in its environment. `--settings` applies to that process only and writes no file, so the user's own settings are never edited. A `claude` started in a shell tab gets neither. `padding` and `hideVimModeIndicator` are copied from the user's own status line when they have valid values.
- Claude Code runs `hivemind-hook statusline` after each assistant message and at a few other moments (session start, `/compact`, a permission mode change). It reads the JSON on stdin and writes the trimmed fields (model, effort, context, cost, `exceeds_200k_tokens`, the two limit windows) to `.hivemind/usage/<terminal id>.json`. Numbers must be finite and between 0 and 1e13, and text is stripped of control characters and cut, so a malformed payload can't put anything else into the file. Files older than 7 days are pruned when a new one is created. The numbers therefore change after each reply, not while Claude is thinking.
- If the user has their own status line (checked in `.claude/settings.local.json`, `.claude/settings.json` and `~/.claude/settings.json`, in that order, on every run), the command runs it with the same input and prints its output unchanged, with a 3-second limit. If it fails or prints nothing, Hivemind prints its own line, such as `Opus | ctx 8% | 5h 24% | 7d 41%`. The usage file is written before the user's command runs.
- `GET /api/ws/{slug}/statusline?term=<id>` (in `server/terms_api.py`) returns `{usage}` for one terminal id (12 lowercase hex characters, else 422) and re-trims the file it reads. `usage` is `null` when the file is missing or unreadable. `useStatusline` in `lib/queries.ts` asks for the active tab's id and has no polling: changes under `.hivemind/usage/` reach the UI on the `statusline` topic.
- While a custom status line is set, Claude Code hides its own footer hints (`esc to interrupt`, `? for shortcuts`) in Hivemind's Claude tab. There is no switch to turn the bar off yet.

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
- Every manager Claude Hivemind runs in this server restarts on the new account and resumes its own chat (`--resume <session id>`). A manager already on the target account is left alone. Shells and command terminals are not restarted and keep the account they started with. New shells use the new account.
- The chip shows a warning mark when the manager of the open workspace still runs on another account than the active one (for example after `hm account use`, or in a second window). Switching or restarting Claude clears it.
- A switch is refused only when the account's folder is missing, when it has no login yet, or when `ui.yaml` can't be saved. Nothing restarts in those cases.
- The first time an account opens a workspace, Claude Code asks whether to trust the folder. Answer it in the Terminal view. The usage bar stays empty until you do.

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

Shells keep their account. A shell tab runs with the account that was active when it opened, so `claude` there uses that account until you open a new shell. Only the manager Claude of Desktop is restarted by a switch. A `claude` you run in a shell tab keeps your own status line, so its usage is not counted per account.

CLI. `hm account list` prints one line per account (`* ` marks the active one) with the email, folder and status, and each problem under it. `hm account add <name> [--no-login]` adds an account and runs `claude auth login` unless `--no-login`. `hm account use <name>` sets the active account for the next Claude start. `hm account rename <old> <new>`, `hm account remove <name>` and `hm account login <name>` do what they say. Errors print the message and exit with 2.

Routes (`server/accounts_api.py`, bearer token like every other route; `{name}` is `default` or a valid account name, else 422):

- `GET /api/accounts`: `{active, home, env_override, accounts, running}`. Each account has `name`, `dir`, `default`, `exists`, `email`, `problems` and `usage`; each running entry has `slug`, `workspace`, `term`, `account` and `busy`. It also saves the newest limits of each running manager.
- `POST /api/accounts` with `{name}`: adds the account and registers the `hivemind` MCP server in its `.claude.json`. Answers 201 with `{account, notes, results}`, or 409.
- `POST /api/accounts/switch` with `{name}`: answers `{active, restarted, failed, snapshot}`. 404 for an unknown name, 409 for a missing folder, a missing login or an unsaved `ui.yaml`. A manager that can't restart is listed in `failed`.
- `POST /api/accounts/{name}/login` with `{slug}`: opens the `claude auth login` terminal in that workspace and answers its terminal info. 409 when `claude` is not on PATH or there are too many terminals.
- `POST /api/accounts/{name}/repair`: answers `{account, notes, results}`.
- `POST /api/accounts/{name}/rename` with `{new_name}`: answers `{account}`, or 409.
- `DELETE /api/accounts/{name}`: answers `{ok, notes}`, or 409 for the default account, the active account or an account in use in this server.

The hub has an `accounts` topic: a change to `accounts.json` or `ui.yaml` updates the chip in every open window.

## Hive glass shell

Task 19 (2026-11-21). The desktop UI moves onto the Hive glass design system in `docs/design/hive-glass/`. This section is written before the code (unit P0) and describes the target; each unit of the task makes its part true. The contracts are in PLAN.md under "Hive glass shell (task 19)" and "Chat parity (task 19)", and the reasons are in docs/decisions.md under task 19. The TUI is not part of it.

Shell. A 36px caption strip on top (drag region, workspace switch with Ctrl+O, search with Ctrl+K, account chip, update button, Live pill, window controls). Under it a 64px rail with six sections, a 236px sidebar (252px in Hive chat), the main column and an optional 336px drawer, with 12px gutters. A comb and orb backdrop sits behind translucent glass panes. There is no top navigation and no status bar.

| Section | Views |
|---|---|
| Hive chat | `chat` (the Claude panel as a section of its own) |
| Workspaces | `home`, `team`, `notes` |
| Tasks | `board`, `review`, `plans`, `build` |
| Dev tools | `git` (Source control), `files`, `activity`, `channels`, `memory`, `security` |
| GitHub | `github` |
| Settings | `settings` |

The per-view Ctrl+number shortcuts are unchanged. The palette has one command per section. Opening a workspace lands on Hive chat. `TerminalPanel` is mounted once in the same place in every layout, so switching sections never restarts the Claude terminal or the chat stream. Other sections can show the Claude panel at the right or bottom (`panelMode`), or hide it and use the MiniComposer at the bottom of the main column.

Where the status bar's items went: sync state is a Source control badge and a header alert; model and context are in the Hive chat header; workspace and branch are in the Workspaces sidebar header and the caption strip workspace switch; Remote on or off is a Hive chat header button; agents working are rail badges and show in the Hive drawer; Autopilot, auto-approve, tools missing, paused, approvals and security are alert chips in the page header that show only when something is not normal; Live or Offline is the caption strip pill; the version is in Settings, Help.

Themes. Settings > Colour theme lists Night (the default after the final unit), Dusk, Contrast, Classic (the old Hivemind look) and the 36 OpenCode palettes. Night, dusk and contrast are dark and set their own shade, so the Theme select is disabled for them. Classic and the OpenCode palettes stay flat, with no glass. `styles/hive-tokens.css` is a copy of the design package's tokens; legacy names such as `--surface` and `--text` alias them under the hive themes, and the hive names alias the legacy ones under Classic, so old CSS keeps working. A test fails when the copy and `docs/design/hive-glass/tokens.json` differ. Settings also gets a blur slider (0 to 40px), a Glass off switch and a Reduce motion switch. With glass off or blur 0, no `backdrop-filter` is used.

Fonts. IBM Plex Sans and Mono are bundled as local woff2 files (OFL licence notice under Third-party notices in Settings). Nothing loads from the network.

### Preview harness

Agents cannot start the real app (`hm serve` refuses to run inside Claude Code), so UI checks run on a fixture page that exists in Vite dev only:

```
cd desktop
pnpm dev
```

Then open `http://127.0.0.1:1420/preview.html?view=<ViewId>&theme=<theme>&ws=demo`. The query keys are:

| Key | Values |
|---|---|
| `view` | any view id, for example `home`, `board`, `chat` |
| `theme` | `night`, `dusk`, `contrast`, `dark`, `light` |
| `ws` | a workspace slug from the fixtures, `demo` by default |
| `glass` | `off` to remove blur |
| `motion` | `reduce` to stop animation |
| `screen` | a screen fixture name (for example `dialog-model`) that the fake terminal prints, so the chat dock shows with no Claude running |

`src/dev/fakeApi.ts` answers `fetch`, `EventSource` and `WebSocket` for `127.0.0.1` from `src/test/fixtures.ts`, drops writes, refuses every other host and stubs the Tauri globals. The page is not in the production build: the build uses `index.html` only. Playwright runs against it per wave, and the screenshots land in `.hivemind/ui-shots/wave-N/<view>-<theme>.png` in the workspace (Hivemind's own folder, kept out of git). The by-hand checks in the installed app are listed in docs/decisions.md under task 19.

### Chat parity

The chat is meant to behave like the terminal: the same keys, the same commands and the same smoothness, with the terminal one click away. It still reads the transcript of the real `claude` in the PTY and types into it, and Hivemind never starts `claude -p`.

- The terminal under the chat is parked, not hidden. It stays laid out on the same socket and parses all output, so switching to Terminal is instant and nothing reconnects.
- When Claude shows something the chat cannot draw (a picker such as `/model` or `/resume`, a rewind menu, a permission dialog it shows itself, a full-screen view), the terminal appears over the bottom of the chat with a banner, "Back to chat" and "Open full terminal". Every key goes to Claude while it is docked.
- The chat reads Claude's screen from the terminal buffer to tell whether Claude is at its prompt, working or in a dialog. It sends a message only at the prompt, or while Claude works (Claude queues it). Otherwise it docks, keeps the draft and offers "Send anyway".
- The composer forwards Claude's keys: Shift+Tab (permission mode), Alt+M, Alt+P (model), Alt+T (thinking), Alt+O (fast mode), Ctrl+T (task list), Ctrl+B (background), Ctrl+R (history), Ctrl+Enter or Ctrl+X Ctrl+S (send the queue), Ctrl+X Ctrl+K (stop background agents). Esc stops a running turn; on an empty composer, Esc twice opens Claude's rewind menu. Hivemind keeps Ctrl+K, Ctrl+P, Ctrl+O, Ctrl+J and Ctrl+`. Every forwarded key has a palette command.
- Claude's questions and plans (AskUserQuestion, ExitPlanMode) show as cards in the chat and are answered through the permission hook, with "Answer in terminal" as the fallback. Everything else in a dialog is answered in the docked terminal.
- A mode chip under the composer shows the permission mode, as a symbol and a word.
- Slash commands come from one catalog that includes aliases and plugin commands and skills (`plugin:name`). A command that opens a dialog docks the terminal.
- The chat follows rewinds and forks (it shows only the turns Claude kept) and shows background task notices, recaps and TodoWrite checklists.
- Settings > Claude opens in sets whether the Claude panel starts in Chat or Terminal.

`tests/fixtures/fake_claude.py` is a test program that behaves like Claude in a PTY, and `tests/fixtures/parity.json` lists every parity behaviour (P01 to P85) with the layer that tests it. `uv run hm-dev check` fails if a row marked covered has no test.

## Plans view

`views/PlansView.tsx` (activity bar, right after Review) lists every plan for the open workspace, newest first, with a search box, a source filter (`All sources`, `Hivemind tasks`, `Claude Code`) and a rendered preview. Each row shows a source word (`Task` or `Claude Code`, plus `subagent`), the title, the age, and for task plans `task N` with its status word or `task removed`. The detail header has a button that opens the linked task's drawer, the status, `plan review` and `plan approved` words, Open in editor, Copy path and the file's path.

Where plans come from:

- `Task` plans are the files in `.hivemind/plans/`, linked to the task with the same file stem.
- `Claude Code` plans are plan-mode files from the `plansDirectory` folder (when the user's settings set one inside the workspace) and from `~/.claude/plans`. A file is listed only when its name is the `slug` of one of this workspace's Claude sessions (read from the tail of the session transcripts), so other projects' plans never show up. `docs/decisions.md` has the matching rule and its limits.

The routes are in `server/plans_api.py` (`GET /plans`, `GET /plans/{source}/{name}`, `POST /plans/{source}/{name}/open`) and the file logic is in `src/hivemind/plans.py`. The view is read-only: nothing edits, moves or deletes a plan.

Live updates: changes under `.hivemind/plans/` and task status changes arrive on the `tasks` topic, which refreshes the `plans` and `plan` query keys. Claude Code's folders are not watched, so those plans appear when the window gets focus or when Refresh is pressed. The footer says when some older sessions were not checked yet.

## Source control and pull requests

Push and pull state, the sync banner and the pull request flows (task 15). The contract is the "Source control and pull requests" section of PLAN.md.

- Diff style. The file list of Source control has Side by side and Unified buttons (`aria-pressed`), and the palette has `Diffs: side by side` and `Diffs: unified`. The choice is `diffStyle` in the app store and applies to every `DiffView`, including the chat's Changes panel. Unified is the default.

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

Slash commands. `GET /api/claude/ws/{slug}/commands` lists what `/` can run: a fixed built-in list (`slash.BUILTIN`), the project and user commands in `.claude/commands/`, and the skills in `.claude/skills/*/SKILL.md`. Each row has `name`, `description`, `hint` and `source`. It reads at most 16 KB per file and 500 entries (then `truncated` is true), and a project entry wins over a user entry with the same name. The composer has no picker for it yet.

Notes live in `.hivemind/notes/` as Markdown files. Ctrl+Alt+N adds a quick note to Inbox from anywhere.

## How data stays live

The UI subscribes to the open workspace on `/api/stream`. The hub watches `.hivemind/` and the approval queue, maps changed files to topics (`tasks`, `events`, `approvals` and so on), and the UI invalidates only the react-query keys for those topics (`lib/queries.ts`, `TOPIC_KEYS`). Overview and agents also refresh every few seconds so ages and "working" states stay current.

While a window is subscribed, the hub touches the approval heartbeat, so Claude's approval requests come to the desktop app instead of Claude's own prompt.

## Add a view

1. Write `desktop/src/views/MyView.tsx`.
2. Add it to `VIEWS` in `views/registry.ts` (title, icon, shortcut, description) and to the map in `views/ViewHost.tsx`.
3. Add its API fixtures to `src/test/fixtures.ts` and a line to `EXPECT` in `src/test/views.test.tsx`.

The activity bar, palette and Ctrl+number shortcuts pick it up from the registry.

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
