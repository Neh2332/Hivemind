<p align="center">
  <img src="assets/hivemind-logo.png" alt="Hivemind logo" width="160">
</p>

<h1 align="center">Hivemind</h1>

<p align="center">
  A desktop workbench for running a team of Claude Code agents, led by a manager agent, on your own Claude subscription.
</p>

<p align="center">
  <img alt="Python 3.11+" src="https://img.shields.io/badge/python-3.11%2B-3776AB">
  <img alt="Tauri 2" src="https://img.shields.io/badge/desktop-Tauri%202-24C8DB">
  <img alt="React and TypeScript" src="https://img.shields.io/badge/ui-React%20%2B%20TypeScript-61DAFB">
  <img alt="Platforms" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-555">
</p>

## Overview

Hivemind runs Claude Code as a native chat inside a desktop window and builds the rest of a software engineer's day around it: a task board, plan and code review, approvals, source control, GitHub pull requests and Actions, a file browser, test runner and shells.

Hivemind runs your manager's Claude Code session on your Claude subscription, as a native chat (through the Claude Agent SDK), and makes no other AI calls. Hivemind uses no API keys: the chat refuses to start when one is set and stops if Claude Code reports one. Usage counts against your subscription's limits; if your organization turns on extra usage, Claude can bill beyond those limits, and the chat warns you when a turn uses it. Hivemind writes the agent files, enforces its rules through Claude Code hooks, watches the files the agents write, and gives you one place to see and approve their work. Its own code opens no network connections beyond 127.0.0.1, and tests enforce that; the Claude Code process talks to Anthropic, as it does in any terminal.

## Features

### Manager and team

- A manager agent reads every message, answers simple ones itself, hands small jobs to a Haiku intern and sends planning and hard questions to Opus.
- Fixed routing rules in the hook score each message as simple, moderate or complex in well under a millisecond, with no AI involved. Prefixes such as `quick:`, `sonnet:` and `opus:` force a level.
- Agents are defined once in `.hivemind/team.yaml`. Hivemind generates a chat, an execute and a planning variant of each one as Claude Code subagents.
- Temporary role workers (Front-end Developer, Back-end Developer, Test Engineer, Docs Writer, Security Reviewer and others) get one brief, only their role's tools and only the files they may change. Hivemind removes each worker when its run ends and keeps its brief, report and token count.
- Models are set by alias (`opus`, `sonnet`, `haiku`), so every agent runs the newest version of its model.

### Hivemind Desktop

- A window with a grouped sidebar, a command bar, a native chat with Claude Code and a drawer for your own shells (see Getting around below).
- Board: tasks by status with drag and drop, or the Move to… menu on each card.
- Review: the manager's summary, the reviewer's verdict, changed files and diffs, line comments, a pending review you finish with Comment, Approve or Request changes, and a Conversation tab.
- Build: one-click workflows (Plan feature, Build next task, Senior PR review, Ship PR), the Autopilot loop and the Beads backlog.
- Source control: changes, commits, branches, history graph, compare, stashes, tags and remotes, with push and pull state (see Push, pull and pull requests below).
- GitHub: sign-in, pull requests (create, review, edit, check and merge) and Actions runs with failed-job logs and re-run.
- Files, Tests and Shells: search the workspace, run the project's tests and jump to failures, and watch the shells Claude runs in the background.
- Team, Channels, Memory and Security views, desktop notifications, and a title bar button that rebuilds and restarts the app.
- A context ring in the chat header that opens the session's usage: context used, an estimate of the session cost and the 5-hour and weekly limits.
- Claude accounts: add a second Claude account (its own `~/.claude-<name>` folder and login), then switch the manager's Claude to it from the title bar chip in two clicks. The manager's Claude chat resumes on the new account, and chats, Claude's memory, plans, plugins, skills and your `CLAUDE.md` are shared.
- A limit toast offers the account with the least use when the active one reaches a 5-hour or weekly limit. Hivemind never switches by itself and never reads or stores your login.
- Agents can't read Claude login files or switch accounts. Account details are in docs/desktop/README.md.

### Getting around

Inside a workspace the sidebar on the left lists pages in four groups. Work has Home (the manager's Claude chat), Inbox (with Security), Review, Agents (Team and Channels), Plans, Tasks (Board and Build) and Notes. Code has Workspace (Files), Run & preview, GitHub (Source control and GitHub) and History (past chats and Activity). Integrations has Gelato Connect, shown while the Gelato station is on. Setup has Context (with Memory), Usage, Environment and Settings. The bell next to the wordmark opens Notifications, and the account card at the bottom opens Workspaces.

- Ctrl+K (or Ctrl+Shift+P) opens the command bar from anywhere, a shell included. It searches agents, files, pull requests and commands, and every view, setting and action has a command there. Tab switches the scope, a leading @, # or > picks agents, pull requests or commands, and Ctrl+Enter sends the text to the manager. Ctrl+P finds a task by number.
- Ctrl+O switches workspace. Ctrl+/ lists every shortcut, including the Ctrl+number keys that open a view directly.
- F6 moves to the next pane (sidebar, page, Claude chat, message box) and Shift+F6 goes back. A shell keeps Tab for itself, so F6 is the way out of it.
- Ctrl+= and Ctrl+- make everything bigger or smaller, from 80 to 300 percent. Settings, Accessibility, Text size has the same buttons and a reset. While a shell has focus these keys go to the shell instead.
- Below 960 pixels wide (for example at a high zoom) a Menu button at the top replaces the sidebar and opens the same navigation in a drawer.
- After every page change, focus moves to the page heading and the window title names the page and the workspace.

### Accessibility

Hivemind Desktop aims at WCAG 2.2 AA, and automated tests check it on every view.

- Every page has landmarks, one top heading, and "Skip to main content" and "Skip to Claude" links on the first Tab.
- Everything works from the keyboard. Lists, menus and tabs move with the arrow keys and act on Enter or Space, and moving focus never changes the page. Escape closes only the top dialog or menu, and focus goes back to where it was.
- Status is always a symbol plus a word, never colour alone. Text contrast is at least 4.5:1 in both modes (Higher contrast makes secondary text and borders stronger), and focus rings and control borders at least 3:1.
- Settings, Accessibility has Text size, Terminal screen reader mode and tooltips on cut-off text. Screen reader mode is off by default because it slows large output; turn it on when you use NVDA or another screen reader. Settings, Appearance has Higher contrast and Motion (follow system, reduce or full).
- Screen readers announce toasts. Errors stay until you close them; other toasts last 6 seconds and pause while the pointer or focus is on them.
- Windows high contrast mode keeps focus rings, buttons and the current sidebar row visible.
- At 320 CSS pixels wide (300 percent zoom on a 960 pixel window) pages reflow with no sideways scrolling. Shells, diffs, the board, data tables, the file tree and the code editor are the exceptions: they scroll in both directions, as WCAG allows for two-dimensional content.

### Gelato station

The Gelato section drives the Gelato Connect skills through the workspace's manager Claude. Hivemind never runs the Gelato CLI and never contacts Gelato. Each button sends a fixed request to the manager's Claude chat, Claude runs the skills and writes JSON files into `.hivemind/gelato/`, and the section shows those files as plain text.

- It is on in every workspace. "Hide Gelato here", or the Gelato switch in the Environment and tools drawer, turns it off for one workspace.
- Pages: Overview (session, areas, drafts waiting and Ask Claude…), Dashboards (orders and print jobs, workflows and setup, inventory and procurement, quotes and shipping, each with Refresh), Drafts, and Skills (the installed Gelato plugins, their updates and request templates for the Ask box).
- States, with the same text on every Gelato page: off in this workspace; not installed for this Claude account, with the `/plugin` steps, Open Claude and Run Gelato setup… when the setup plugin is there; installed but turned off in Claude's plugin settings; and on the Session card, Signed out or Expired with Sign in….
- Gelato keeps its sign-in per computer user, so signing in from one workspace signs in every workspace on this computer. Each workspace's Session card shows what its own manager last reported, and Check session refreshes it.
- A change to your Gelato account is always a draft first. Drafts lists every field the change sends, real changes first, next to Claude's report of the current values. Confirm restates the command and every value. Hivemind then types the run request, and Gelato's own browser approval asks you again before anything changes.
- A button that can't type right now says why and types nothing: Claude is busy or waiting for an answer, an approval is open, Hivemind is paused, Autopilot is running, or Hivemind typed in the last few seconds.
- If Claude runs a Gelato commit or delete without a draft you confirmed, Hivemind shows its approval popup naming the command. Gelato queries can show Claude Code's own permission prompt, because the Gelato CLI lives in Claude's plugin folder.

### Approvals and guardrails

- When Claude Code runs in auto or bypass permissions mode, Hivemind blocks nothing and shows no popups (full control); Claude Code's own mode decides. Stop and Pause still work, and the calls Hivemind would have stopped are labelled `full control` in Activity and Security. The points below apply in every other mode.
- The manager chat starts in auto mode each time Hivemind starts. Pick Default in the composer's mode chip to turn the guardrails below back on for that run.
- GitHub-related actions (push, pull, fetch, clone, remotes, the `gh` CLI, github.com) pause and show an approval popup with the exact command, who asked and a risk level.
- A Gelato Connect commit or delete that doesn't match a draft you confirmed in the Gelato section shows the same popup.
- Anything Claude Code itself would ask about reaches the same popup through the PermissionRequest hook.
- The PreToolUse hook enforces task status rules, pause and stop in code. Agents need your approval to change Claude, git, shell or startup settings, read credentials, create links or use the network.
- Hivemind's private folders (approvals, watcher notes, worker manifests, locks, review comments, usage snapshots) cannot be written by agents under any path spelling.
- A rule-based watcher spots agents that repeat a failing call or edit outside their files, and adds a short note to the agent's next tool result.

### Review comments

The Review view works like a GitHub pull request review, for tasks instead of pull requests.

- Hover a line in a diff and click the plus button to comment on it. Added and context lines use the new line number, removed lines use the old one. The Conversation tab takes general comments that don't point at a line.
- Add single comment posts it at once and types it into the Claude tab. Start a review (then Add review comment) keeps the comment pending: only you see it, and Claude hears nothing until you finish the review. The Finish review button shows how many are pending.
- Finish review posts every pending comment together with an optional summary, as Comment (the task status stays), Approve or Request changes. Approve keeps the usual confirm and merge, and the comments are posted with it. If the approval fails, they stay pending. Request changes sends the task back to the manager (or a plan back to planning) with the comments in the note. Approve and Request changes work only while the task waits for your review.
- Each thread has Reply and Resolve. A resolved thread collapses to one line. A pending comment can be deleted.
- A comment is marked Outdated when the line it points at has changed or is gone from the task's diff. Outdated threads show above that file's diff and in Conversation.
- The Review view's Conversation tab and the task drawer's Conversation tab list every thread, with submitted reviews as cards.
- Claude answers with `hm task comments N` (the open threads), `hm task reply N <comment-id> "<text>"` and `hm task resolve N <comment-id>`. Agents can read `.hivemind/reviews/` but can't write it, so a comment from you can't be forged.

### The manager chat

- The header is one row with the chat title, a line under it with the status, workspace, branch and queued count, the context ring, the model chip, Chats, New chat, a session panel button and a "..." menu. The "..." menu has Rename chat, Restart Claude, Show or Hide changes, Show or Hide shells and, when the chat sits beside another page, the panel position, Maximize panel and Hide panel.
- The session panel on the right holds Approvals, Team, Plan, Notes, Shells and Changed files. The header button shows or hides it, and Hivemind remembers the choice. When it is hidden, or the window is narrow, the plan shows above the message box.
- When subagents run, a row of tabs above the thread lists the Manager and each subagent. Pick a subagent to read only its thread. It is read-only: the message box is disabled until you choose Back to Manager. The Team section in the session panel picks the same agent.
- The message box has icon buttons for Attach, `@` (mention a file) and `/` (commands). The chip beside them shows the permission mode. Click it to open a wheel and choose Default, Accept edits, Plan, Auto or Bypass. While Claude works, Send becomes a Steer or Queue menu, and a round Stop button appears with "esc to interrupt".
- Several tool calls in a row collapse into one "Used N tools" card. Approvals show inline in the thread with Approve and Deny buttons and leave a one-line receipt. A pull request that Claude opens with `gh pr create` shows as a card.

### The context ring and usage

The ring in the chat header shows how much context is left. Click it to open the usage details for the session:

- the context used (with a small meter), the model and effort, and the session cost, which is Claude Code's estimate at API list prices and not what your subscription is billed
- the 5-hour and weekly limits with the time until each resets, on Pro, Max and Ultra plans, once the first reply has arrived. An item is left out when Claude Code doesn't send it, and a limit shows as high at 80% and as limit reached at 100%.
- how long ago it was updated, with "(old)" after 30 minutes.

The numbers come from the chat's Claude Code messages (the init message, rate limit events, each reply's token counts and each turn's result). Hivemind saves them to `.hivemind/usage/<chat id>.json`, so they update during and after each reply and survive a restart. The session cost and durations count from when Claude last started. A `claude` you start in a shell keeps your own status line. No settings file is changed.

### Engineering toolkit

Hivemind can set up these tools per workspace, locally, without touching your `CLAUDE.md`, `.mcp.json` or `.claude/settings.json`:

| Tool | What it gives Claude |
|---|---|
| Serena | Find code by symbol instead of reading whole files |
| Context7 | Current docs for the libraries you use |
| Playwright | Open a page in a browser and check a UI change |
| Ponytail | Rules for small, reviewed changes and a pull request review skill |
| Beads (`bd`) | A local project backlog that Claude claims, builds and closes |
| BMAD | Planning skills: brief, PRD, architecture and stories |

Installs run only when you click Install, in a shell you can watch in the drawer.

Hivemind pre-approves only the Serena and Playwright tools that read code or drive the browser page, by name. Claude Code asks for the others. Hivemind always blocks the tools that run code directly (`serena_repl`, `execute_shell_command`, `browser_run_code`, `browser_run_code_unsafe`), also in mod mode, so commands go through the Bash tool where Hivemind can check them. Playwright MCP is pinned to 0.0.86; Serena runs from its git main with `--agent-interface tools`.

### Push, pull and pull requests

Source control always says where the current branch stands, with a symbol and a word: `✓ Up to date`, `↑ 2 to push`, `↓ 3 to pull`, `↕ 2 to push, 3 to pull`, `○ Not published`, `○ Upstream deleted`, `! No remote`, `! Detached HEAD` or `○ No commits yet`. A pull count says "as of the last fetch" and when, because Hivemind only knows what the last fetch saw.

- One primary button fits the state: Add a remote, Publish branch, Push N commits, Pull N commits or Create branch here. Fetch is always there. Push is disabled when the branch has diverged, so you pull first. Nothing in Hivemind force-pushes.
- The Changes tab shows a sync banner under the commit box with Show commits (what will be pushed or pulled). Commit and push sits next to Commit. After a commit, a toast says it is not pushed yet and offers Push. The status bar shows the state next to the branch whenever there is something to push or pull, and opens Source control when clicked.
- A branch that tracks a differently named upstream (for example `git switch -c fix origin/main`) is never pushed from Hivemind, because a push could move another branch. It shows the reason and no Push button.
- A rejected push offers Pull and push. A pull on a diverged branch is a merge.
- A pull request has buttons for the next step (Merge, Review or Ready for review), then Review, Edit, Check out and Open on GitHub. Review, Edit and Merge open dialogs. The Merge dialog offers only the methods the repo allows, warns about failing checks, requested changes and a blocked merge state, and refuses to delete a local branch that holds commits on no remote. The Checks tab lists each check with a symbol and a word, and the Files tab shows the diff per file.
- New pull request looks for an existing PR for the branch first. It lists the unpushed commits and pushes them before opening the PR. On `main` it asks you to make a branch first.
- Command palette: Push current branch, Pull current branch, Fetch from remotes and View pull request for this branch.
- Hivemind calls `gh` only on a click or while a GitHub view or dialog is open. PR bodies and comments go to `gh` on standard input, so long or multi-line text arrives unchanged.

### Stays out of your git

Everything Hivemind creates (`.hivemind/`, `CLAUDE.local.md`, `.claude/settings.local.json`, generated agent files) is listed in the repository's private `.git/info/exclude`. Hivemind never edits `.gitignore`, `.gitattributes`, `CLAUDE.md` or `.claude/settings.json`.

## Requirements

- Windows 10 or 11, macOS or Linux
- [Claude Code](https://docs.claude.com/en/docs/claude-code) signed in to a Claude subscription
- Git
- [uv](https://docs.astral.sh/uv/) (installs Python 3.11 or later if needed)
- For the desktop app: Node.js with pnpm, and the Rust toolchain for [Tauri 2](https://tauri.app/start/prerequisites/)
- Optional: the GitHub CLI (`gh`) for the GitHub view

## Installation

Clone the repository and install the `hm` command as an editable uv tool:

```
git clone https://github.com/Neh2332/Hivemind.git
cd Hivemind
uv tool install --editable .
hm doctor
```

This puts `hivemind`, `hm` and `hivemind-hook` in `~/.local/bin`. Because the install is editable, changes to the Python code apply the next time a command starts.

Build and install the desktop app:

```
cd desktop
pnpm install
pnpm tauri build
```

The Windows installer lands in `desktop/src-tauri/target/release/bundle/nsis/` and installs for the current user. The app runs `hm serve` from the `hm` on your PATH.

## Quick start

```
cd path/to/your/project
hm init --template software
hm desktop
```

`hm init` makes the folder a workspace: it creates `.hivemind/`, the agent files, the hooks and the manager rules, and it is safe to run again. `hm desktop` opens the app on that workspace with the manager's Claude chat ready.

Create agents in the Team view (+ New agent), then talk to the manager in the Claude tab. Tasks, plans, reviews and approvals show up in the app as the agents work. The Plans view lists every plan Claude wrote for the workspace, including Claude Code plan-mode plans.

## How it works

```
Hivemind Desktop (Tauri + React)
        |  HTTP and WebSocket, 127.0.0.1 only, bearer token
        v
hm serve (FastAPI)  ---- PTY ---->  claude (manager)  --hooks-->  hivemind-hook
        |                                 |                            |
        |                                 | subagents from team.yaml   | events, approvals,
        v                                 v                            v policy checks
.hivemind/  tasks/  plans/  channels/  memory/  events.jsonl  (watched and streamed to the UI)
```

- `hm serve` is a local FastAPI server. The desktop app starts it, talks to it over 127.0.0.1 with a bearer token, and gets live updates from a file-watching stream.
- The manager runs as a native chat: the server drives Claude Code through the Claude Agent SDK and streams the chat to the desktop over a WebSocket. Every shell runs in a pseudo-terminal owned by the server, shown with xterm.js over a WebSocket.
- `hivemind-hook` runs on every Claude Code hook event. It uses only the Python standard library, stays fast and always exits 0. It records events, enforces policy, adds routing notes and workspace context, and queues approvals in `~/.hivemind/approvals/`, outside every workspace.
- Task files are Markdown with YAML front matter. A dev task moves through backlog, planning, plan review, in progress, in review and needs approval. Only you move it to done.
- `hm mcp` is a stdio MCP server that gives Claude Code, Claude Desktop and Zed read tools and rule-checked write tools. It can list approvals but never answer them. Besides tasks and messages, Claude can spawn and retire workers, answer review comments, queue watcher notes for agents, read and change the Beads backlog and read the manager chat. Write tools are for the manager only. Hivemind pre-approves the `hivemind` tools, so Claude Code doesn't prompt for them.

See [PLAN.md](PLAN.md) for the full design and [docs/decisions.md](docs/decisions.md) for every deviation and verified Claude Code fact.

## Command reference

| Command | What it does |
|---|---|
| `hm desktop [path] [--view git]` | Open Hivemind Desktop on a workspace |
| `hm serve` | The local API Hivemind Desktop uses (the app starts it) |
| `hm init [path] [--template blank\|software\|work\|personal]` | Make a folder a workspace (safe to re-run) |
| `hm new <Name>` | Create a workspace under `~/Hivemind/<Name>` |
| `hm ws list\|rename\|archive\|unarchive\|remove` | Manage the workspace registry |
| `hm agents list\|regen [--force]` | List agents or regenerate `.claude/agents/*.md` |
| `hm task new\|list\|show\|log\|status\|worktree` | Task helpers used by the manager and agents |
| `hm task comments N` | List the open review comment threads on task N (pending comments are never shown) |
| `hm task reply N <comment-id> <text>` | Reply to a review comment thread |
| `hm task resolve N <comment-id>` | Resolve a review comment thread |
| `hm msg send <from> <to> --task N "text"` | Agent-to-agent message (checks the talk graph) |
| `hm worker spawn --role R --brief B [--task N] [--files a,b] [--model m]` | Create a temporary one-job worker; also `list`, `show`, `retire`, `clean`, `roles` |
| `hm mem search\|timeline\|show\|recent\|reindex` | Native memory |
| `hm route "message"` | Show how a message would be routed and why |
| `hm route wrong simple\|moderate\|complex`, `hm route on\|off\|stats` | Correct the last route, switch routing notes, or count routes |
| `hm caps [model tokens\|off]` | Show today's tokens per model, or set a daily cap |
| `hm manager [sonnet\|opus]` | Show or set the manager's model |
| `hm watch list\|clear`, `hm watch note <target> 'text'` | Show or clear the watcher's notes, or queue a note for an agent |
| `hm trust [on\|off\|status]` | Mod mode for a workspace that changes Hivemind itself (only you can turn it on) |
| `hm connect [claude\|desktop\|zed] [--remove] [--status]` | Register the `hivemind` MCP server with Claude Code, Claude Desktop and Zed |
| `hm account list\|add <name> [--no-login]\|use\|rename\|remove\|login` | Claude accounts: list them, add one and log in, choose the one Hivemind starts Claude on, rename, remove (folder and login stay on disk) or log in again |
| `hm mcp [--workspace X]` | The MCP server itself (Claude and Zed start it) |
| `hm open path[:line]` | Open a file in your editor |
| `hm refs list\|clean\|pin\|unpin` | Reference clones in `.hivemind/refs/` |
| `hm doctor [--fix]` | Check the install and environment |
| `hm status` | One-screen text summary |
| `hm mock` | Write fake activity to try the UI without using any AI |
| `hm`, `hm dash`, `hm up` | The original terminal UI (frozen: it runs but gets no new features) |

Global options: `--plain` (screen-reader friendly, no symbols or animation) and `--theme hivemind-dark|hivemind-light|high-contrast|monochrome`. `NO_COLOR=1` switches to monochrome and `HIVEMIND_REDUCED_MOTION=1` stops animation.

## Development

```
uv sync
uv run hm-dev check            # ruff, unit, security, server, UI, snapshot and performance tests
uv run hm-dev check --fast     # skips the performance budgets
uv run hm-dev check --all      # adds real-terminal E2E tests (needs uv tool install --editable .)
uv run hm-dev snapshots        # compare visual snapshots and open the report
```

Desktop:

```
cd desktop
pnpm install
pnpm tauri dev                 # Vite on 127.0.0.1:1420 plus the Rust shell and hm serve
pnpm test                      # vitest render tests
npx tsc --noEmit               # type check
uv run hm-dev desktop-update   # rebuild, reinstall and restart the installed app
```

Tests never reach GitHub or Claude. They set `HIVEMIND_NO_AUTOSTART=1`, replace `claude` with a Python echo program and point `HIVEMIND_GH` at a fake `gh`. Claude Code's shell sets `NO_COLOR=1`; `hm-dev` unsets it, but plain `pytest` runs need it removed first.

Read [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) and [docs/TESTING.md](docs/TESTING.md) before changing behavior. Every change ships with tests at the right layer and passes `uv run hm-dev check`. GitHub CI runs only the desktop job on Windows: type check, UI tests and `cargo check` of the Tauri shell. Run `uv run hm-dev check` locally for the Python side.

## Project layout

```
src/hivemind/
  cli.py             hm and hivemind entry point
  hook.py            hivemind-hook (standard library only)
  policy.py          approval and deny rules used by the hook
  routing.py         rule-based message classifier
  workers.py         temporary role workers
  store/             task, plan and team file models (file formats are contracts)
  gen/               team.yaml to agent files, manager rules and policy
  server/            hm serve: FastAPI app, terminals, live stream, git and GitHub routes
  mcpserver.py       hm mcp, a stdio MCP server
  toolkit.py         engineering toolkit table and per-workspace switches
  gelato_station.py  Gelato station file contract, draft checks, decisions and prompts
  gelato_skills.py   read-only reader for the installed Gelato Connect plugins and catalog
  autopilot.py       Autopilot gates, circuit breaker and limits
  tui/               the frozen Textual terminal UI
desktop/
  src/               React + TypeScript UI (views, terminal, components, lib, tests)
  src-tauri/         Tauri 2 shell that starts hm serve
tests/               unit, security, server, UI, snapshot, performance and E2E tests
docs/                design decisions, development and testing guides, desktop guide
```

## Security

`tests/test_security.py` attacks Hivemind the way a prompt-injected agent or a planted file would, and the suite fails if any attack gets through. The command check is a denylist, so it cannot see inside a script an agent writes and then runs. Keep Claude Code's own permission prompts on for Bash as a second line of defense.

## License

Private repository. All rights reserved.
