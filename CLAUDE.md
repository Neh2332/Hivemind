# Hivemind (tool repo)

This repo is the Hivemind tool itself. PLAN.md is the design; docs/decisions.md records every deviation and verified Claude Code fact. Read both before changing behavior.

## Layout

- `src/hivemind/cli.py`: argparse entry point for `hivemind` and `hm`.
- `src/hivemind/hook.py`: `hivemind-hook`. Standard library only, must stay fast and always exit 0. When a call's `permission_mode` is `auto` or `bypassPermissions` it sends no permission decision and only records the call (full control); Stop and Pause still deny.
- `src/hivemind/policy.py`, `scan.py`, `workflow.py`: enforcement used by the hook. Standard library only.
- `src/hivemind/store/`: pydantic models and file loaders. File formats here are contracts; change PLAN.md first.
- `src/hivemind/gen/`: team.yaml to `.claude/agents/*.md`, the manager section of CLAUDE.local.md, and `.hivemind/policy.json`.
- `src/hivemind/gitexclude.py`: the Hivemind block in `.git/info/exclude` that keeps Hivemind's files out of the user's git.
- `src/hivemind/gitclient.py`: the Git tab's git operations (stage, commit, fetch, pull, push, branches, stash, tags). Only the UI uses it, and only on a user click.
- `src/hivemind/mcpserver.py`: `hm mcp`, a stdio MCP server (standard JSON-RPC, no SDK) that gives Claude read tools and rule-checked write tools. It never answers approvals and, inside a workspace, sees only that workspace.
- `src/hivemind/connect.py`: `hm connect`. Registers the server with Claude Code (`claude mcp add-json --scope user`), Claude Desktop and Zed, and adds Zed tasks. Edits Zed's JSONC files in place without dropping comments and backs every file up to `~/.hivemind/backups/`.
- `src/hivemind/editor.py`: opens files in Zed, VS Code, Cursor or the system default (`editor` in `~/.hivemind/ui.yaml`, or `HIVEMIND_EDITOR`).
- `src/hivemind/routing.py`: the rule-based message classifier the UserPromptSubmit hook uses (simple, moderate, complex). Standard library only, bounded regexes, scans at most 20,000 characters.
- `src/hivemind/agent/`: the manager chat. `session.py` (ChatSession and ChatManager, the only place that drives `claude_agent_sdk`), `normalize.py` (SDK messages to chat items), `coalesce.py` (50 ms delta batching), `requests.py` (`can_use_tool`: questions, plan approval, tool approvals through the approvals queue), `history.py` (transcript parser for resumed chats), `chatfile.py` (`.hivemind/chat/` items and index). The only package allowed to import the SDK, and only inside functions.
- `src/hivemind/server/chat_api.py`: `WS /api/chat/{slug}` and the `/api/ws/{slug}/chat/*` routes, plus `manager_target`, which routes every manager message to the chat. The manager runs only in the chat; Desktop never starts a manager terminal.
- `src/hivemind/workers.py`: temporary role workers (`hm worker spawn`), their manifests and logs in `.hivemind/workers/`, and removal on SubagentStop. Standard library only.
- `src/hivemind/caps.py`, `budget.py`: daily token caps per model and context-size budgets.
- `src/hivemind/ghclient.py`: the GitHub tab's `gh` calls (Actions runs, logs, re-run, repo list, clone). Only `tui/` may import it; it runs only on a click.
- `src/hivemind/search.py`, `testrunner.py`: workspace search (ripgrep or built-in) and test command detection, running and output parsing for the Files and Tests tabs.
- `src/hivemind/toolkit.py`, `provision.py`, `beads.py`: the engineering toolkit. The tool table and per-workspace switches (`.hivemind/toolkit.json`), `provision.ensure` (writes `.hivemind/mcp.json`, Beads init, git exclude, manager section, tool allow rules; runs before a manager start and never raises) and the `bd` client.
- `src/hivemind/ambient.py`: the short workspace-state note (branch, PR, top Beads task, UI selection) the hook injects when it changes. Standard library only.
- `src/hivemind/autopilot.py`: the Autopilot decision logic (gates, breaker, limits). `server/autopilot_api.py` drives it by typing into the manager's Claude terminal.
- `src/hivemind/gelato_skills.py`: read-only reader for the installed Gelato Connect plugins, enabledPlugins, skills, catalog, and the Gelato home's installed.json and latest.json. Standard library only.
- `src/hivemind/gelato_station.py`: the Gelato station file contract, readers, validate_draft, decisions with the frozen body, prompts, gate and prune. Standard library only.
- `src/hivemind/server/gelato_api.py`: the Gelato station routes under /api/ws/{slug}/gelato. It types into Claude only through `_gate_and_submit` with `TermSession.claim`.
- `src/hivemind/trust.py`: mod mode (`hm trust on|off`). In a trusted workspace the hook records every call and blocks none. Only the user can turn it on.
- `src/hivemind/server/toolkit_api.py`: toolkit, install, Beads and context routes.
- `src/hivemind/init.py`: `hm init`. Must be idempotent and must never remove existing settings or hooks.
- `src/hivemind/server/`: `hm serve`, the local API Hivemind Desktop uses (FastAPI, 127.0.0.1 only, bearer token). See docs/desktop/README.md.
- `src/hivemind/actions.py`: user task and run actions shared by the TUI and the server.
- `src/hivemind/desktop.py`: `hm desktop`, which opens the desktop app on a workspace.
- `desktop/`: Hivemind Desktop (Tauri 2 shell in `src-tauri/`, React + TypeScript UI in `src/`, the manager chat in `src/chat/`, render tests in `src/test/`).
- `src/hivemind/tui/`: Textual app. `app.py` (themes, palette), `lobby.py`, `dashboard.py` (screen and actions), `panes.py` (tabs), `widgets.py`, `agent_form.py`, `state.py`, `terminal.py` (pyte + ConPTY/pty emulator that runs the real claude CLI), `chat.py` (chat panel, divider, prefs in `~/.hivemind/ui.yaml`), `git_pane.py` (Git tab), `github.py` (GitHub tab and clone picker), `devtools.py` (Files, Tests and Shell tabs).

## Rules

- Hivemind runs the manager's Claude Code through the Claude Agent SDK on the user's subscription login, and imports the SDK only in `src/hivemind/agent/`. It makes no other AI calls, uses no API keys, never runs `claude -p`, and its own code never opens non-localhost connections (`hm serve` binds 127.0.0.1 only). The Claude Code child process talks to Anthropic, as it does in the terminal. Agents may not run `claude -p`. Tests enforce this. The Git tab runs the user's `git` (fetch, pull, push) only when the user clicks.
- `gitops.py` (agent and task flow) is limited to the user-confirmed merge, `merge --abort`, and worktree add/remove. Every other git write lives in `gitclient.py`, which only `tui/` may import.
- The terminal view must stay event-driven: redraw on output, only changed lines. No polling loops faster than 1 per second.
- Every keyboard action needs a clickable equivalent (button, context menu or palette command), declared in `CLICK` in `tests/test_mouse_audit.py`; the test fails otherwise. Lists and tables use `MenuList`/`MenuTable` so they get right-click menus.
- Tests never reach GitHub or Claude: `HIVEMIND_GH` points at `tests/fixtures/fake_gh.py`.
- Status is never color-only: always a word, plus a symbol outside `--plain`.
- Hivemind's files must never show up in the user's git: workspace settings go to `.claude/settings.local.json`, the manager section to `CLAUDE.local.md`, and everything Hivemind creates is listed in `.git/info/exclude`. Never write `.gitignore`, `.gitattributes`, `CLAUDE.md` or `.claude/settings.json`.
- No inline code comments.
- Every view passes axe; the a11y.test KNOWN ratchet stays empty.
- Text and UI contrast comes from theme tokens, never raw colours.
- Spacing, type and radius use the Midnight tokens in `desktop/src/styles/midnight.css` (`--space-*`, the `font: var(--body)` style type tokens, `--radius-*`), not raw px; the spacing.test BASELINE stays empty. `design-system/midnight-terminal-hivemind/tokens.json` is the source of truth for every value.
- Click targets are at least 24px.
- No `outline: none` without a focus ring in its place.
- Every overlay returns focus to the element that opened it.
- Don't name methods on Textual widgets with names Textual already uses (for example `_render`).

## Development and testing

Follow `docs/DEVELOPMENT.md` (rules that keep changes from breaking Hivemind or the machine) and `docs/TESTING.md` (test layers and how to add tests). Every change ships with tests at the right layer and passes `uv run hm-dev check`.

## Commands

- `uv run hm-dev check` runs ruff, unit, security, server and performance tests plus the desktop typecheck and vitest. `--tui` adds the frozen terminal app tests, snapshots and budgets, `--all` adds the real-terminal E2E tests (needs `uv tool install --editable .`), `--fast` skips the performance budgets.
- `uv run hm-dev snapshots` compares visual snapshots and opens the report; `--update` approves the current screens.
- Plain `uv run pytest` skips E2E. Tests set `HIVEMIND_NO_AUTOSTART=1` and replace `claude` with a Python echo program, so they never start Claude.
- Claude Code's shell sets `NO_COLOR=1`; `hm-dev` unsets it, plain pytest runs need `Remove-Item Env:NO_COLOR` first.
- Edit files with the Edit tool or Python; PowerShell 5.1 `Get-Content`/`Set-Content` round-trips corrupt UTF-8.
- `uv run hm mock` in a test workspace exercises the UI without AI usage.
