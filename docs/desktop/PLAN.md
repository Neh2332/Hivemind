# Hivemind Desktop

Hivemind Desktop is a native window for Hivemind with a VS Code style layout: an activity bar, views, a built-in terminal that runs the real `claude` CLI, and a status bar. Claude inside the terminal keeps controlling Hivemind the same way it does today, through the `hivemind` MCP server and the hooks.

## Architecture

```
┌──────────────── Tauri window (WebView2, ~10 MB) ────────────────┐
│ React + TypeScript UI                                            │
│  activity bar · views · xterm.js terminals · status bar          │
└───────────────▲──────────────────────────────▲──────────────────┘
                │ HTTP (REST, JSON)            │ WebSocket (live updates, terminals)
┌───────────────┴──────────────────────────────┴──────────────────┐
│ hm serve (Python, FastAPI, 127.0.0.1 only, bearer token)         │
│  reuses WorkspaceState, workflow rules, approvals, gitclient ... │
│  PTY sessions: claude (manager) and shells via ConPTY / pty      │
└───────────────▲─────────────────────────────────────────────────┘
                │ files in .hivemind/ (events.jsonl, tasks, approvals)
┌───────────────┴─────────────────────────────────────────────────┐
│ claude CLI in the PTY ── hooks (hivemind-hook) ── MCP (hm mcp)   │
└─────────────────────────────────────────────────────────────────┘
```

- The Tauri shell (Rust) is thin: it starts `hm serve` as a child process, hands it a random token over stdin, and gives the token and port to the UI. It stops the server when the window closes.
- `hm serve` owns all Hivemind logic. It is the only process the UI talks to. Nothing in it opens a connection outside 127.0.0.1.
- Terminals run in `hm serve`, not in Rust, so the PTY code stays next to `launch.claude_args` and the environment stripping Hivemind already does.

## Security rules

- The server binds to 127.0.0.1 only and refuses requests without the bearer token. The token is never written to disk or put in an environment variable, so Claude and the shells running in the PTYs cannot read it and cannot answer their own approvals.
- The server checks the `Host` header (127.0.0.1 or localhost with the right port) to block DNS rebinding, and checks `Origin` on WebSockets.
- Every write goes through the same rules as the TUI: user moves, plan approval, merge only with PASS or an explicit override, approvals answered only here.
- `hm serve` refuses to start when `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT` or `HIVEMIND_DESKTOP` is set, and the hook policy refuses any agent command that starts `hm serve`, `hm desktop` or the server module, wherever `hm` appears in the command. Together these stop an agent from starting its own server with a token it knows and answering its own approvals.
- Limit: Hivemind runs as your Windows user, like Claude. The approval queue is ordinary files under `~/.hivemind/approvals/`. The hook policy blocks agents from touching that folder, but this is a Hivemind rule, not an operating system boundary.

## Stages

Each stage ends with its tests passing. Status as of 2026-11-09: all stages done.

1. Backend API (done). `hm serve` with token auth, workspaces, overview, team and live agents, tasks and user task actions, activity, channels, approvals with heartbeat, security items, memory search, run control, and a live update stream.
2. Terminal backend (done). PTY sessions over WebSocket for the manager chat and shells, with resize, input, replay on reconnect and exit codes.
3. Desktop shell (done). Tauri 2 + React + Vite, Hivemind theme built around the logo, custom title bar, activity bar, status bar, server lifecycle, command palette and shortcuts.
4. Terminal UI (done). xterm.js Claude panel with split layout, shell tabs, copy and paste, links, restart and new chat, Remote Control toggle.
5. Core views (done). Workspaces home, Team with running subagents, Board with drag and drop, task drawer, approvals dialog and Review.
6. Developer views (done). Review diffs, Activity, Channels, Files and search, Memory, Security, Settings.
7. Source control and GitHub (done, added at the user's request). Changes, commit and amend, history of any branch, commit details, compare, branches (switch, merge, rebase, rename, delete, publish), stashes, tags, remotes, undo, cherry-pick, revert, reset; GitHub sign-in through gh, pull requests (open, review, comment, merge, close, check out, edit) and Actions.
8. Claude Code integration (done). MCP connection check and one-click `hm connect`, "Hand to Claude" and "Ask Claude" actions, native notifications for approvals.
9. Packaging (done). `hm desktop`, Windows installer, app icons from the logo, docs, CI job.

## Layout

```
desktop/                Tauri app
  src/                  React UI
  src-tauri/            Rust shell
src/hivemind/server/    hm serve
tests/server/           backend tests
```

## Running it during development

```
uv sync
cd desktop
pnpm install
pnpm tauri dev
```

`pnpm dev` alone runs the UI in a browser against a server started with `uv run hm serve --dev`, which prints its port and token.
