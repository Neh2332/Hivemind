# Decisions

Decisions made while building Hivemind from PLAN.md. Each entry says what was decided and why. Newest at the bottom.

## 2026-11-06 Naming and install (M0)

- Product, command and package are `hivemind`, with `hm` as the short alias. The hook entry point is `hivemind-hook`.
- PyPI already has an unrelated `hivemind` package (1.1.12). Hivemind is not published to PyPI; it installs from this folder with `uv tool install`, so there is no clash in practice. If it is ever published, it needs another distribution name (for example `hivemind-tui`) while keeping the `hivemind`/`hm` commands.
- `hivemind` and `hm` were free on this machine's PATH.
- Python is pinned to 3.13 from uv's managed builds (`.python-version`). The Microsoft Store Python 3.11 on this machine takes about 118 ms just to start, against about 45 ms for uv's build, and the hook runs on every Claude Code event.

## 2026-11-06 Claude Code facts verified against the docs

Checked against code.claude.com docs (2.1.x) before relying on them:

- The subagent tool is `Agent` (renamed from `Task` in 2.1.63; `Task` still works as an alias). Hivemind handles both names.
- Hooks fired inside a subagent carry `agent_id` and `agent_type`. Hivemind uses `agent_type` to attribute events and to apply per-agent rules (web access, chat-tier write limits, pauses).
- `SubagentStart`/`SubagentStop` exist and carry `agent_type`; `SubagentStop` also carries `last_assistant_message`, which Hivemind scans for `MESSAGE: <recipient>`.
- A PreToolUse hook blocks a call by printing `{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": "..."}}` with exit 0. Hivemind uses this form so a hook bug can never turn into a non-zero exit.
- Subagent frontmatter supports `effort` (low to max) and `autoCompactWindow`. Generated agents set `effort` from team.yaml (default high) and `autoCompactWindow: 300000`.
- Settings use `effortLevel` (low, medium, high, xhigh; `max` is not accepted there). `hm init` sets `effortLevel: high` and `model: opus` in the workspace's `.claude/settings.json`.
- Compaction: `CLAUDE_CODE_AUTO_COMPACT_WINDOW=300000` in settings `env`, so every model compacts at 300k tokens. (Changed 2026-12-08: the old `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE=30` multiplied with a 300k window and compacted at about 90k, so sessions started near 88% full. `hm init` now removes the old 30.)
- Permission rules use `Bash(cmd *)` and `PowerShell(cmd *)`. Windows paths are normalized to POSIX form before matching. Deny rules cover both shells.
- Agent files are picked up within seconds without a restart, except for the first file in a new `agents` folder. `hm init` creates `.claude/agents/` up front so the first agent loads without a restart in most cases. The UI says to restart the claude pane only when that applies.
- Transcripts live in `~/.claude/projects/<cwd with every non-alphanumeric char replaced by ->/<session>.jsonl`. This encoding is not documented as a contract; Hivemind prefers `transcript_path` from hook input (stored in `.hivemind/session.json`) and only derives the folder for the Chats tab and analytics.
- Token usage comes from `message.usage` on assistant records, deduplicated by `message.id`. This schema is not documented either, so analytics are best-effort.

## 2026-11-06 Agent-to-agent messaging (M4 check)

Claude Code has an experimental agent-teams feature (`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`, `SendMessage`). It is off by default, has one team per session, cannot resume in-process teammates and is marked experimental. Hivemind keeps channel files plus manager relay as the mechanism, which is stable and readable. Revisit when agent teams leave experimental status.

## 2026-11-06 Hook performance

The plan's target is under 50 ms per hook call. On this Windows machine, Python 3.13 itself takes about 55 ms to start and a full `hivemind-hook` call measures about 80 to 90 ms. The hook imports only the standard library, lazy-loads the policy and scanner, and always exits 0, so Claude Code is never blocked by an error. Reaching 50 ms on Windows would need a compiled hook; not worth it now.

## 2026-11-06 Startup time

`hm` imports in about 0.6 s cold on this machine, of which Textual itself is about 0.26 s. That is slightly above the 500 ms Windows target. Panes could be lazy-loaded later if it matters.

## 2026-11-06 Task model additions

- Statuses add `planning` and `plan_review` to the plan's list so the Opus plan and its review are visible states. Board columns map them into "In progress".
- Front matter adds `kind` (`dev` or `quick`), `plan_review`, `review` and `plan_approved`. Quick tasks (questions, docs) skip the plan requirement. Dev tasks cannot reach `in_progress` without a plan file and `plan_review: PASS`.
- Only the user sets `done` (through Approve or a confirmed Board move). Agents get a clear refusal.
- `hm task new/status/log/worktree` and `hm msg send` give agents one deterministic way to write tasks and messages, which keeps formats exact and saves tokens. `hm task status` enforces the same transition rules as the hook.

## 2026-11-06 Enforcement layers

1. Claude Code deny rules in `.claude/settings.json` (both Bash and PowerShell forms).
2. The PreToolUse hook (`hivemind-hook`), which reads `.hivemind/policy.json` (generated from team.yaml) and `.hivemind/state.json`. It enforces per-agent web access by role and tier, the chat tier's channel-only writes, protected files, secrets, network commands, installs, `.hivemind/refs/` being read-only, workspace boundaries, pause/stop and task workflow transitions.
3. A PostToolUse snapshot check (`.hivemind/taskstate.json`) that reverts invalid status changes made by other routes (for example a Bash `sed`) and logs them.

The temp folder and `~/.claude` stay readable for subagents, because Claude Code stores large tool results and its scratchpad there.

Known gap: if you hand-edit a task's status in an editor while no Hivemind write happened in between, the next agent-triggered snapshot check may treat it as an agent change. Use the Board or the Review screen to change status.

## 2026-11-06 Launcher

- Windows Terminal (`wt`) is preferred: one window named `hivemind`, one tab per workspace with claude on the left, the Office top right and the dashboard bottom right.
- Windows Terminal is not installed on this machine, so `hm up` falls back to opening claude in a new console window and running the dashboard in the current terminal. `hm doctor` suggests `winget install Microsoft.WindowsTerminal`.
- tmux is used on macOS and Linux (session `hm-<folder>`, `mouse on`).
- Pause and stop are implemented in the PreToolUse hook, never by keystroke injection. A stop clears itself on the next `Stop` or `UserPromptSubmit` event.

## 2026-11-06 Memory

- Native mode is the default: SQLite FTS5 at `.hivemind/index.db`, built from files only (`hm mem reindex`). Entry IDs are `m-` plus 6 hex characters of a hash of path and heading, so they stay stable across reindexing.
- Research files and anything starting with `> Untrusted` are stored with trust `untrusted` and shown that way.
- `<private>...</private>` text is replaced with `[private]` before indexing.
- In claude-mem mode the Memory tab reads the local worker's HTTP API (`/api/health`, `/api/observations`, `/api/observation/<id>`), checked against worker 15.11.0 on this machine. The client refuses any host other than localhost.
- claude-mem is installed on this machine. `hm init` warns about its separately metered background usage in native mode and gives the per-project disable command.

## 2026-11-06 Office character

An original star-shaped mascot: a top point, arms as side points, a face, a body block and two legs, 7 columns by 4 rows. It is not based on any company logo. Monochrome mode puts the agent's initial on the body and face.

## 2026-11-06 Usage soft cap

`usage_soft_cap_tokens_per_day` in `~/.hivemind/defaults.yaml` (0 = off). The Lobby sums today's tokens from transcripts across workspaces. Above 80% it sets `auto_paused` in low-priority workspaces' `state.json`, which blocks new task creation (`hm task new` and new task files) while work in progress continues. Set `usage_override: true` in a workspace's `state.json` to opt out.

## 2026-11-06 Lobby and switching

Clicking a Lobby card opens that workspace's dashboard in the same Hivemind window, and `Ctrl+W` or `◂ Lobby` switches back. Other workspaces keep running because their `claude` sessions are separate processes. "Start manager" (header button, Lobby right-click menu, or `hm up`) opens `claude` for the workspace, resuming the last chat with `--resume <id>` or `--continue`. This works the same with or without Windows Terminal.

## 2026-11-06 Verified with a real session

A real `claude` session (Claude Code 2.1.319, Haiku) in a test workspace produced `session_start`, `prompt`, `tool_use`, `blocked`, `stop` and `session_end` events, and the PreToolUse hook blocked `git push origin main`. Claude Code ignores a workspace's `permissions.allow` entries until the folder has been trusted once interactively; deny rules and hooks apply regardless.

## 2026-11-07 Manager chat inside Hivemind

The manager chat is now embedded instead of opening a separate terminal. The dashboard's left panel runs the real interactive `claude` CLI in a pseudo-terminal (ConPTY through `pywinpty` on Windows, `ptyprocess` elsewhere) and renders it with the `pyte` terminal emulator. This keeps the plan's rule that all AI runs in the user's interactive session; Hivemind only relays keystrokes and draws the screen.

- The chat starts automatically when a workspace opens (`--resume <id>` or `--continue` when a previous chat exists). Set `chat_autostart: false` in `~/.hivemind/ui.yaml` to start it by hand.
- While the chat has focus, all keys go to Claude except F6 (back to the dashboard), F8 (layout) and Ctrl+Q (quit, which asks first). The dashboard's `q` and number keys only act when the dashboard has focus.
- Layout (split, chat only, dashboard only) and the chat width are saved in `~/.hivemind/ui.yaml`.
- Each workspace's chat keeps running when you switch to the Lobby or another workspace. Quitting Hivemind ends them after a confirm; the conversations stay on disk and resume next time.
- `hm up --external` keeps the old behavior (Windows Terminal tab, tmux or a console window).
- pyte does not implement the alternate screen buffer or every xterm extension. Claude Code draws in the main buffer, and its trust dialog, prompt and colors render correctly in tests on this machine.
- The Office's full room now draws from 48 columns wide, so it still fits beside the chat.

## 2026-11-07 No branches by default; approvals instead of hard blocks

Requested by the user: Hivemind is mainly a terminal agent manager. It must not create branches or push unless the user says so, and security decisions should be easy to see and answer.

- `team.yaml` has `use_branches: false` by default. Tasks get no branch, `hm task worktree` refuses without `--yes`, and the manager and agent briefs say to work on the checked-out branch and not to create branches, commit, push or merge unless the user asks in the chat. `use_branches: true` restores per-task branches and worktrees, and Review's Approve then merges.
- `hm init` no longer runs `git init`.
- The Review tab shows working-tree changes (`git diff HEAD` plus untracked files) for tasks without a branch. Approve marks them done.
- Policy results are now either hard blocks (stop, pause, delegation paused for a flagged task, task workflow, chat-tier write limits, `claude -p`, agent use of `hm init/up`) or approvals (push, branch or worktree creation, merge/rebase/reset --hard/fetch/pull, network commands, installs, secrets, settings files, paths outside the workspace, web access outside an agent's role, running code in `.hivemind/refs/`).
- An approval pauses the tool call: the hook writes `.hivemind/approvals/pending/<id>.json` and waits up to 9 minutes (PreToolUse hook timeout is 600 s). Hivemind shows a popup with the exact command, agent, task and reason. Approve returns `allow`, Reject returns `deny` with "do not retry", Always allow stores the exact tool and command in `.hivemind/approvals/always.json`. If Hivemind is not open (no `.hivemind/ui-heartbeat` in the last 6 s) or nobody answers, the hook returns `ask` and Claude's own prompt appears.
- Verified with a real Claude Code 2.1.319 session: Claude Code's `permissions.ask` rules take precedence over a hook's `allow`, so an approved `curl` was still refused while `Bash(curl *)` was an ask rule. Hivemind therefore no longer writes deny or ask rules, and `hm init` removes the ones older versions added (only exact matches of its own rules; the user's rules stay). After that change an approved `curl --version` ran, and a rejected command was not retried.
- Suspected prompt injection also pops up: Allow (resume the task) or Block (quarantine the file).

## 2026-11-07 Embedded terminal fixes

- Overlapping lines came from drawing half-finished frames. Claude Code wraps each repaint in synchronized-output mode (`CSI ? 2026 h/l`); the terminal now keeps showing the last complete frame until a repaint finishes (with a 250 ms safety limit).
- pyte mis-parses some sequences Claude Code sends: `CSI > 4 m` (modifyOtherKeys) became "underline on", `CSI < u` (kitty keyboard protocol) printed a stray "u", and colon-style SGR parameters printed garbage. These are removed or rewritten before pyte sees them. Escape sequences split across reads are held until complete.
- Claude Code runs fullscreen and turns on mouse reporting, so the mouse wheel and left clicks are passed through to it (SGR mouse encoding).
- Right mouse button: drag to select and copy (Windows clipboard through the Win32 API), click for Copy screen, Copy all output, Copy whole conversation (from the session transcript) and Paste. Copies Claude makes itself through OSC 52 also reach the Windows clipboard.
- `CLAUDECODE` and related variables are removed from the child environment, so a Hivemind started from inside another Claude session still starts a normal manager session.
- The Board rebuilt its cards without waiting for the old ones to be removed, which raised `DuplicateIds` and could stall the UI. It now awaits removal before mounting.
- The dashboard's file watcher ignores the approval heartbeat and the approvals folder.

## 2026-11-07 Git tab, remembered setup, Intern, numbered workers, faster terminal

Requested by the user.

- Git tab (key 6, `tui/git_pane.py`) with the operations of VS Code's git panel: stage, unstage, discard, commit, commit and push, amend, undo last commit, fetch, pull, pull with rebase, push, publish, force push with lease, sync, branches (switch, new, new from, rename, delete, force delete, merge, rebase), commit graph (checkout, branch, tag, cherry-pick, revert, reset), stashes, remotes and tags, merge/rebase Continue and Abort, and a full output log. The current branch is also in the top bar, read from `.git/HEAD` without running git.
- These operations live in `gitclient.py`, separate from `gitops.py`. They run only on a user click and are not agent actions, so they do not go through approvals. The earlier rule "git writes are limited to the confirmed merge" now applies to `gitops.py` (agent and task flow); a test checks that only `tui/` imports `gitclient`. Fetch, pull and push make network connections through the user's git; Hivemind's own code still opens none.
- git runs with `GIT_TERMINAL_PROMPT=0` (no hidden credential prompt that would hang) and `GIT_OPTIONAL_LOCKS=0` (so `git status` does not rewrite the index, which would retrigger the file watcher). The tab refreshes from a `watchfiles` watcher on the workspace that skips `.git/objects`, `node_modules`, `.hivemind` and similar folders, and only reloads while the tab is visible.
- `.hivemind/ui-heartbeat` and `.hivemind/approvals/` are now in the managed `.gitignore` lines; they showed up as untracked changes.
- Remembered setup: theme, layout, chat width, last tab and Git view per workspace, and the last workspace go to `~/.hivemind/ui.yaml` when they change and again on quit. `hm` with no arguments reopens the last workspace (palette: "Settings: reopen last workspace" toggles it).
- Workers are named "Worker N". Templates and the new-agent form use the next free number; `hm init` renames agents that still have the old template names (Devon, Riley, Rae, Dana, Remy, Ari, Wren, Pat) and leaves names the user typed.
- The `ask-quick` helper is replaced by `intern` (Haiku, high effort, can edit files and run Bash). The manager section tells the manager to hand simple tasks to the Intern without a task file, read its full report, check it, and relay the result; the Intern returns `NOT SIMPLE:` when a task is bigger than it looked. Everything else gets the full flow, and the manager section says plans never skip detail. Policy treats `intern` like a work-tier agent with docs-only web access.
- Models stay as aliases (`opus`, `sonnet`, `haiku`) because Claude Code resolves each alias to the newest model in that family; every agent and the manager run at high effort.
- Terminal: the 30-per-second poll is gone. The reader thread wakes the view through `call_soon_threadsafe` when output arrives (at most one pending wake), the view repaints at most 60 times a second, rebuilds only the rows pyte marks dirty, caches rendered lines, and refreshes only the changed line regions. A keystroke echo now costs about 0.1 ms of snapshot work instead of about 6 ms for a full 50x200 frame, and an idle chat does no work apart from a 1-second safety check. The approval heartbeat file is written every 2 seconds instead of every 0.5.

## 2026-11-07 Hivemind stays out of the user's git

Requested by the user: the Git tab in Align showed only Hivemind's own files, in a repository the old `hm init` had created. Hivemind must not show up in the git history of the user's projects.

- Verified with Claude Code 2.1.319: `CLAUDE.local.md` is loaded next to `CLAUDE.md`, and hooks in `.claude/settings.local.json` run.
- The manager section now goes to `CLAUDE.local.md`, and hooks, allow rules, env, model and effort go to `.claude/settings.local.json`. `hm init` moves them out of `CLAUDE.md` and `.claude/settings.json` (only Hivemind's own block, hook entries, allow rules and the values it set, and only when the file has Hivemind's hook in it) and deletes either file if nothing else is left.
- Hivemind no longer writes `.gitignore` or `.gitattributes`. `hm init` removes the lines it added earlier (only when its `# Hivemind` header is present) and deletes the file if nothing else is left.
- `gitexclude.py` writes a marked block to `.git/info/exclude` (found with `git rev-parse --git-path`, so worktrees work) listing `/.hivemind/`, `/CLAUDE.local.md`, `/.claude/settings.local.json` and each generated agent file by name, so the user's own agent files stay visible. It runs on `hm init`, when the Git tab first loads a repository, and after Initialize in the Git tab.
- `.hivemind/` (tasks, plans, memory) is no longer meant to be committed. It stays on this machine.
- Align's `.git`, created by the old `hm init`, had no commits, objects or refs and was deleted. The Git tab offers Initialize if the user wants a repository there.
- The empty `.git` in the Hivemind program folder (no commits, objects or refs) was deleted too: git looks upward for a repository, so anything inside that folder would have been treated as part of it.
- Every git call Hivemind makes (`gitclient`, `gitops`, `gitexclude`) sets `GIT_CEILING_DIRECTORIES` to the workspace's parent, so git never walks above the workspace into an enclosing repository. A workspace with no repository of its own shows "not a git repository" in the Git tab, naming the enclosing repository if there is one, and `hm init` warns when a workspace sits inside another repository.

## 2026-11-07 Scrolling the chat garbled the text

The user saw old and new chat text merge into unreadable lines when scrolling up. Causes found by capturing a real Claude Code 2.1.319 session through ConPTY and testing pyte 0.8.2 directly:

- pyte's `draw` stops at any zero-width character that is not a combining mark and throws away the rest of the text in that call. Claude's output often has the emoji variation selector (U+FE0F, as in ✔️ and ⚠️) and zero-width joiners, so parts of lines went missing, and Claude's later relative cursor moves (`CSI n C`, which it uses a lot when repainting) landed on the wrong text.
- Claude Code counts a character followed by U+FE0F as 2 columns; pyte counted 1.
- pyte has no alternate screen. Claude Code switches to it (`?1049h`) for its fullscreen view, which overwrote the normal screen and its scrollback.
- pyte's `HistoryScreen` scrolls back by moving lines in and out of the live buffer and jumps back to the bottom before every write, so output that arrived while scrolled up was drawn onto a shuffled screen.
- When part of a wide character was overwritten, pyte still drew the whole wide character, so the rest of the line shifted one column.
- pyte ignores `CSI S`, `CSI T` (scroll up and down) and `CSI b` (repeat character).

Fixes in `tui/terminal.py`: `TermScreen` (a `pyte.Screen` subclass) filters text before pyte sees it (U+FE0F widens the previous character to 2 columns, joined emoji and skin tones fold into one 2-column character, other invisible characters are dropped), keeps a real alternate screen with the normal screen saved and restored, keeps its own scrollback that only the normal screen feeds, and handles `CSI S`, `CSI T` and `CSI b`. Scrolling back is now view-only: the live screen keeps updating underneath, the view stays on the same lines while new output arrives, the bottom row says how far up you are, and typing or scrolling down returns to the live chat. Rows are normalized so every line is exactly as wide as the panel. In Claude's fullscreen view the wheel still goes to Claude, which scrolls its own transcript.

Verified with a live session: 120 lines of emoji-heavy output stayed intact at the bottom, scrolled up, partway down and back at the bottom.

## 2026-11-07 Claude and Zed integration

Requested by the user: Hivemind should sync with Zed, and Claude should be able to see, understand and talk to Hivemind.

- `hm mcp` is an MCP server on stdio, written against the JSON-RPC wire format with the standard library (no `mcp` package, which pulls in an HTTP stack). It speaks protocol versions 2024-11-05 through 2025-11-25 and sends server instructions that explain what Hivemind is. It never calls Claude and opens no network connections, so the "no outbound AI calls" rule holds.
- Write tools (`create_task`, `log_task`, `set_task_status`, `send_message`, `flag_for_user`) reuse the code behind `hm task` and `hm msg`: `check_transition` with actor `agent`, the talk graph, the pause and soft-cap check, `strip_hidden` and the injection scanner. `policy.py` refuses them for any agent other than the manager. Generated subagents have explicit tool lists, so they don't get them anyway. No tool answers an approval; `pending_approvals` is read-only.
- Workspace independence: when the session's folder (MCP roots, `CLAUDE_PROJECT_DIR` or the server's cwd) is inside a workspace, every tool uses that workspace and refuses others, and `workspaces` lists only it. Outside a workspace (Claude Desktop, a session in the home folder) tools take `workspace`, or use the only registered one.
- `hm connect` registers the server as `hivemind` at Claude Code's user scope (through `claude mcp add-json`, not by editing `~/.claude.json`), in Claude Desktop's config and in Zed's `context_servers`. Zed forwards its MCP servers to ACP agents, and the Claude adapter also reads Claude Code's own config. Using the same name in both places means Zed's Claude sees one `hivemind` server. Checked on this machine: `claude mcp get hivemind` reports Connected.
- Zed's Claude adapter (`@agentclientprotocol/claude-agent-acp` 0.101.0, Agent SDK 0.3.318) starts Claude Code with `settingSources: ["user", "project", "local"]`, so a Zed session in a workspace loads `CLAUDE.local.md` and the hooks in `.claude/settings.local.json`. The SDK sets `CLAUDE_CODE_ENTRYPOINT=sdk-ts` and hooks inherit it. The hook tags those events `client: zed/sdk` (shown as "via zed/sdk") and writes their SessionStart to `.hivemind/client-session.json` instead of `session.json`, so a Zed conversation never replaces the manager chat Hivemind resumes. Any Agent SDK app gets the same label; the hook has no cheap way to tell Zed apart from other SDK clients.
- Zed's settings.json and tasks.json are JSONC. `connect.py` inserts or replaces only its own key or task objects in the original text, so comments and the user's formatting stay. It parses the result before writing and leaves the file alone if anything fails. Each changed file is backed up to `~/.hivemind/backups/`.
- Hivemind to Zed: `editor.py` opens files with `zed <workspace> <file>:<line>`, so they land in the workspace's window. Order is Zed, VS Code, Cursor, system default, overridable with `editor` in ui.yaml or `HIVEMIND_EDITOR`. Entry points: Lobby card menu, task viewer, plan viewer, Board card menu, Git tab Open button (`e`), palette.
- Fixed while testing: `init_workspace` reused the `name` parameter as a loop variable when cleaning legacy `.gitignore`/`.gitattributes` lines, so workspaces created by `hm init` or `hm new` since then were registered as ".gitattributes". The existing Align and Work entries predate that loop and are correct.

## 2026-11-07 Security audit and hardening

Requested by the user: test Hivemind against attacks and against its own mistakes that could affect or leak the PC. Done with bandit, pip-audit (no known vulnerabilities in the locked dependencies), an independent audit, and `tests/test_security.py`, which holds an attack test for every finding.

- Approval queue: moved from `<workspace>/.hivemind/approvals/` to `~/.hivemind/approvals/<folder>-<sha256 of the path>/`, outside every workspace. Agents could write the old folder (a case variant or 8.3 name got past the checks) and pre-approve their own commands through `always.json`, or forge a pending entry whose id was a `..` path so that clicking Approve or Reject overwrote any `.json` file. Ids must now match `YYYYMMDDTHHMMSS-xxxxxx`, the id comes from the file name, and agent writes into the queue are refused outright. Old `always.json` files in workspaces are ignored.
- Approval popups for Write and Edit show the full content and its sha256, and "Always allow" matches that exact content, not just the path.
- Program lookup: on Windows, a bare program name is searched in the current folder first, so a `git.exe`, `claude.cmd`, `zed.cmd` or `hm.cmd` planted in a workspace would have run. Hivemind sets `NoDefaultCurrentDirectoryInExePath`, resolves every program to an absolute path with `paths.safe_which`, uses `%SystemRoot%\System32\cmd.exe`, and agents need approval to write executables or scripts named after common tools.
- Git: every git call Hivemind makes passes `-c core.fsmonitor=false -c core.pager=cat -c diff.external= -c protocol.ext.allow=never` (and `--no-ext-diff --no-textconv` for diff, show and log), because the Git tab's automatic `git status` ran whatever `core.fsmonitor` in `.git/config` named. Agent writes under `.git/`, `git config` writes, `git -c`, submodules and `ls-remote` need approval. Hooks still run on a commit the user clicks.
- Task workflow: the hook's front-matter parser now reads YAML tags, anchors, aliases, block scalars, quoted keys and yes/on the way `yaml.safe_load` does; unusual YAML in a task file needs approval; the revert removes continuation lines. `hm task` and the MCP tools first check for unapproved agent edits (actor `agent`) and then record only the task file they changed, instead of accepting every pending change as the user's. PostToolUse checks tasks after every command.
- Policy, files: writes to Claude Code's own settings, agents, hooks, skills and plugins (`~/.claude` except `projects` and `plans`), `~/.claude.json`, `~/.hivemind`, `~/.local/bin`, Zed's and Claude Desktop's config, the Startup folder, PowerShell profiles, shell rc files, `.gitconfig` and `~/.ssh` need approval for every agent, the manager included. Paths are resolved with `realpath`, so junctions and symlinks cannot hide the real target; creating links needs approval. Reading credentials (`~/.claude/.credentials.json`, `.git-credentials`, `.ssh`, `.aws`, `.azure`, `.kube`, `.docker/config.json`, GitHub CLI `hosts.yml`, `.env`) needs approval. Subagents may read outside the workspace only in this workspace's Claude project folder, Claude's plugins and skills, and `%TEMP%\claude`. Network (UNC) paths are refused before any file call, because Windows would connect to the server.
- Policy, commands: more patterns need approval: encoded or dynamic PowerShell (`-enc`, `iex`), registry Run keys, scheduled tasks, services, `setx`, nested shells (`bash -c`, `cmd /c`, `Start-Process`, `mshta`, `rundll32`), commands stored in variables, 8.3 short names, DNS and other network tools, `[System.Net.*]`, deletes outside the workspace, listing environment variables, `uvx` and similar runners. Agents may only send messages as themselves and cannot set `HIVEMIND_AGENT`. The command filter remains a denylist: a script an agent writes and then runs is not inspected. Real isolation needs Claude Code's own permission prompts (do not auto-approve Bash for agents) or an OS sandbox.
- MCP: outside a workspace folder only `workspaces` works unless `mcp_outside_access` in ui.yaml (or `hm connect --outside read|full`) allows more. A pinned server (`hm mcp --workspace X`) counts as inside.
- Smaller fixes: Block (quarantine) only moves files under `.hivemind/{channels,research,plans,tasks,memory}`; the default-app fallback never starts executables or scripts; tokens and `KEY=value` secrets are redacted from events and the security log; console titles are sanitized; pasted text cannot end bracketed paste early; the claude-mem client accepts only `http://localhost` and does not follow redirects; the scanner's hidden-character regex uses escapes instead of literal bidi characters; channel bodies cannot contain a forged `### ... ->` header.
- Hook cost after these changes: about 75 to 86 ms per call on this machine, the same as before.

## 2026-11-08 M14 testing foundation, M16 logo, workspace management, speed

- Test layers and the `hm-dev` command are described in `docs/TESTING.md`; the rules for changes are in `docs/DEVELOPMENT.md`. `hm-dev check` runs ruff, the parallel suite (pytest-xdist), visual snapshots (pytest-textual-snapshot, recorded on Windows), performance budgets and, with `--all`, real-terminal E2E tests that drive the installed `hm` through ConPTY with keys and SGR mouse clicks. CI runs the same.
- Workspaces: re-creating an archived workspace now restores it (it used to stay archived and invisible); `hm init` no longer registers new workspaces as ".gitattributes". The Lobby has Delete (moves the workspace, or only Hivemind's files for folders outside `~/Hivemind`, to `~/.hivemind/trash/` with a restore record), Remove from Lobby, a Show archived toggle, Trash with Restore, and name validation. "Reopen last workspace" skips archived ones.
- Real-terminal bugs found by the E2E suite: Enter on a Lobby card also pressed the dashboard's menu button once the screen had switched (fixed by stopping the key on the card); the Git tab put focus in the commit box so number keys typed into it (the box now takes focus only on click or `c`); tabs that did not fit scrolled out of reach (six main tabs plus a More menu); Esc on Help now goes back.
- Speed: agent statuses are cached per data version and second; the Office no longer re-describes every event each frame; the Lobby keeps one state per workspace and reloads only changed files; cards update in place instead of being remounted (remounting lost keys typed during the rebuild); hidden panes refresh when shown; only changed task files are re-parsed; YAML uses the C loader; the Activity feed tracks a running event count (it stopped updating once 5000 events were loaded).
- Store and policy read a task's status, review and plan approval with the same strict parser, so unusual YAML can never make the UI show a status the hook did not check.
- Under 110 columns the dashboard shows one panel at a time (F6 switches) instead of a cramped split.
- Logo: `assets/hivemind-logo.png`, drawn with quadrant block characters from pre-rendered grids (`tui/logo_data.py`, no image library at run time) on the Lobby when the window is at least 48 rows tall and on the About screen. `--plain`, `NO_COLOR` and the monochrome theme show a text wordmark.


## 2026-11-08 M15 mouse-first and accessibility

- `tests/test_mouse_audit.py` lists, for every key binding in `tui/`, the button, menu item or palette command that does the same thing. A new key without an entry fails the test. For buttons the test runs the key's action and clicks the button with the same method replaced by a counter, so both must reach the same code. Only arrow-style navigation may be exempt, and each exemption needs a reason.
- Bugs it found: after a button inside a tab switched tabs, Textual moved focus back into the hidden tab and that tab became active again, so the dashboard looked frozen (focus now moves to the tab bar first). The Board's Open and Move buttons did nothing because clicking them took focus away from the card (the Board now remembers the last clicked card, and Move opens a column menu). Right-clicking a changed file in the Git tab staged it. The workspace switcher, pick dialog and replay window could only be closed with Esc. The Lobby's Refresh had no mouse equivalent (now in the palette).
- Every list and table has a right-click menu (`MenuList`, `MenuTable` in `widgets.py`). Table menus mirror the toolbar buttons above them by pressing the same button.
- Accessibility checks from the frontend-ui-engineering skill that apply to a terminal: text contrast is at least 4.5:1 in all four themes (tested, including Textual's dim style); focus is visible in every theme and in `--plain` (cards use reverse video there); every dialog takes focus when it opens; Tab never gets stuck and never leaves the current tab.
- The chat bar shows "Chat · running" with the full claude command in a tooltip, so it no longer truncates.

## 2026-11-08 M17 smart routing

- Verified against the Claude Code hooks and subagents docs (through a docs agent, 2026-11-08): UserPromptSubmit can add context with `hookSpecificOutput.additionalContext` (capped at 10,000 characters); no hook can change the model of the main session or of one turn; subagent files in `.claude/agents/` are picked up within seconds without a restart; SubagentStop input has `agent_type`, `agent_id`, `agent_transcript_path` and `last_assistant_message`; the Agent tool takes a per-call `model` alias.
- Because a hook cannot switch the session's model, routing works by instruction: the hook scores the message and adds a one-paragraph note telling the manager whether to answer directly, hand off to Haiku, use Sonnet, or send planning to Opus first. The manager's own model is a team setting (`manager.model`, `hm manager sonnet|opus`, Analytics button). New workspaces default to Sonnet as the front desk with a new read-only Opus `architect` helper for hard questions; existing workspaces keep the Opus value already written in their team.yaml.
- The classifier (`hivemind/routing.py`, standard library) scores request type first: questions start at 0, change requests at 2, and only clearly trivial edits (color, text, typo, rename, punctuation, unused code, short single-target edits) drop back to simple. Bugs and symptoms, how/why questions, new features, infrastructure, conversions, many parts and listed steps add points; planning words (design, architecture, migration, security, performance, risk, system-wide scope) and explicit requests to plan add the most. 0-1 simple, 2-4 moderate, 5+ complex.
- Accuracy: the first keyword design scored 9 of 20 on a fresh set of casual prompts. After restructuring around request type it scores 89 of 90 across three labeled sets (46 used for tuning, 24 held out then tuned, 20 written afterwards; the last set informed the restructure, so it is not a clean blind test). The one miss sends a small edit to Sonnet instead of Haiku. The test requires 95% overall and that no complex prompt is ever routed to Haiku.
- Hardening: an early version took over 60 seconds on a 2 MB prompt because a file-path regex was quadratic. Every repeat in the classifier is now bounded, only the first 20,000 characters are scanned, and a test feeds it worst-case inputs. Typical cost is about 0.07 ms per message.
- Agents cannot run `hm route` or `hm manager` (only `hm task`, `msg`, `mem` and `refs` are allowed) and cannot write `.hivemind/routing.json`. Subagent prompts are not routed.

## 2026-11-08 M18 temporary role workers

- `hm worker spawn --role R --brief B [--task N] [--files a,b] [--model m]` (`hivemind/workers.py`) writes `.claude/agents/w-<role>-<4 hex>.md` with one brief, the role's tools only, the files it may change and a model, plus a manifest and a log in `.hivemind/workers/`. Claude Code picks up new agent files within seconds (verified in the docs), so the manager runs the worker right away with the Agent tool.
- Role library: Front-end Developer, Back-end Developer, Test Engineer, Docs Writer, DevOps Engineer, Data Engineer (edit), Security Reviewer and Researcher (read-only). Any other name becomes a custom role with developer tools. Aliases match whole words only ("Accessibility Specialist" once matched "ci" and became DevOps).
- Model rule: the manager may pass `--model`; otherwise the brief is scored with the M17 classifier. Small single-file jobs get Haiku, anything moderate or touching several files gets Sonnet, complex implementation still gets Sonnet (Opus plans it first), and Opus is used only for read-only reviews and analysis.
- Lifecycle: SubagentStart marks the worker running; SubagentStop deletes its agent file, stores its last message, sums the tokens from `agent_transcript_path`, appends the outcome to the log and writes a `worker_done` event. SessionStart and `hm worker clean` remove workers that never ran (after 12 hours, or at once with `--now`). Cleanup only deletes agent files that have a finished Hivemind manifest, never a user's own `w-*.md`.
- Policy: only the manager may run `hm worker`; workers cannot start other agents; read-only roles cannot edit or run commands; a worker with assigned files needs the user's approval to edit anything else; `.hivemind/workers/` is protected from agent writes. The brief is quoted in the agent file's front matter so a brief cannot add front-matter keys.
- UI: the Office shows live workers (labelled with a short role and model, for example "Front-end Dev (haiku)") and keeps finished ones for 90 seconds; they cannot be dragged into the saved desk layout. The Workers tab (under More) lists live and past workers with status, model, task, time taken and tokens, with Show log, Remove, Clean up unused and a right-click menu.

## 2026-11-08 M19 token and usage optimization

- Worker token counts come from the worker's own transcript (`agent_transcript_path`), counting each assistant message once by id. Claude Code writes one message across several lines with the same usage, so counting lines overstated it; the Analytics totals already de-duplicated and now the worker totals do too.
- Analytics shows worker tokens by model, role and task, the average finished worker, and a Context size section: the manager instructions in CLAUDE.local.md (about 2,500 tokens on a fresh workspace, read on every manager turn), the largest agent file, the memory handoff and your CLAUDE.md. `hivemind/budget.py` holds the budgets (manager 14,000 characters, agent 10,000, worker 6,000, handoff 8,000, CLAUDE.md 24,000); `hm doctor` warns when one is over, and a test keeps a fresh workspace within them.
- Daily caps per model (`model_caps` in team.yaml, `hm caps opus 2m`, or Caps... in Analytics) are counted from today's transcripts (UTC), cached for five minutes in `.hivemind/usage-today.json`. When a cap is reached, `hm worker spawn` steps down to the next cheaper model (or refuses an explicit `--model`), and the routing note tells the manager not to use that model. Caps are off unless set.
- From the context-engineering skill: worker files now put the job last (closest to where the model starts writing) after the rules and scope, and the manager is told to write worker briefs as a selective include (exact change, files, one pattern to copy, constraints, the check that proves it) and to point to task and plan files by path instead of pasting them.

## 2026-11-08 M20 GitHub

- `hivemind/ghclient.py` runs the user's `gh` (found with `safe_which`, like git) only on a click, with `GH_PROMPT_DISABLED`, no pager, no update notices and no terminal prompts, so it can never hang waiting for input. Only `tui/` imports it (a guardrail test enforces this). Hivemind's own code still opens no network connections.
- The GitHub tab (under More) shows Actions runs for the checked-out branch or all branches, each with a word and a symbol (passed, failed, running, queued, cancelled), with Jobs (failed steps), Failed logs (`gh run view --log-failed`, trimmed to 400 KB), Re-run failed (after a confirm) and Open in browser. A workspace without a GitHub remote says so instead of erroring.
- Clone from GitHub (Lobby button, GitHub tab and palette) lists your repositories and your organizations' with a filter, clones with `gh repo clone owner/name <folder> -- --quiet` into `~/Hivemind/<name>` by default, makes it a workspace with the software template, and offers to open it.
- Inputs that reach `gh` are validated: run ids must be digits; account and repository names must start with a letter or digit (a test caught `-evil` reaching gh as a flag), cannot be `.` or `..`, and branch names cannot start with `-`. Clone refuses a non-empty folder.
- Tests never reach GitHub: `conftest.py` points `HIVEMIND_GH` at `tests/fixtures/fake_gh.py`, which answers with canned JSON and logs every call.
- Under 110 columns the Lobby hides its title and shortens its button labels so the header row still fits.

## 2026-11-08 M21 developer tools

- Files tab: a file tree (skips .git, .hivemind, node_modules, virtualenvs and build folders), a viewer with syntax highlighting from Rich/Pygments (numbered plain text in `--plain`), and a workspace search (`hivemind/search.py`). Search uses ripgrep with `--json`, `--fixed-strings` unless Regex is on, smart case unless Match case is on, and `--` before the pattern so a pattern like `--force` is searched for, not parsed. Without ripgrep (it is not installed on this PC) a built-in walker gives the same results. Results open in the viewer at the line; e or Open in editor opens that line in Zed.
- Tests tab (`hivemind/testrunner.py`): detects pytest (through uv when there is a uv.lock), npm, pnpm, yarn or bun test (ignoring npm's placeholder script), cargo, go and make test. The command runs without a shell (pipes, redirects, `;` and `&&` are refused), after a one-time confirm per command, with live output; failures are parsed for pytest, Jest, Cargo and Go and open in the Files tab. Stop kills the whole process tree (taskkill by full System32 path, not a bare name). Each run is logged to Activity.
- Shell tab: plain terminals (pwsh, Windows PowerShell or cmd on Windows, the login shell elsewhere) in the workspace folder, using the same terminal emulator as the manager chat. Shells survive switching workspaces and stop when Hivemind quits.
- Chats tab is now the sessions hub: a Source column (Claude Code, or "via zed/sdk" for Zed's agent panel and other Agent SDK apps, from the hook's session events) and All workspaces, where Resume opens the other workspace and resumes that session.
- Bug found while building it: a method named `_attach` on the Shell pane replaced Textual's own internal `_attach`, so mounting the tab called it. Renamed, and every private method added this session was checked against Textual's names.
- Speed: the new Files, Tests and Chats tabs load on first view instead of when the dashboard opens, and Board columns show 60 cards with "Show N more", which took the first switch to a 200-card board from about 600 ms to about 180 ms. The budget test now reads the workspace once before timing, as the load budget already did, because Windows Defender scans freshly created files on first read. A game was running during these runs and pushed tab switches to 405-470 ms in the budget test; the budgets pass with HIVEMIND_PERF_SLACK=1.5, and a strict run on an idle machine is still to do.

## 2026-11-08 M22 integration check

- Report: `docs/reports/2026-11-08-integration.md`. Claude Code shows the server connected; the command in Zed's settings completes the MCP handshake and answers tools; a Zed agent-panel session was simulated at the hook (the real Zed window was not driven) and shows in Activity as "via zed/sdk"; a new real-terminal test drives the Git tab while git changes things from outside.
- Fixed while checking: the `workspaces` MCP tool said "No Hivemind workspaces yet" when every workspace was archived; it now names the archived ones and how to unarchive them. The routing module no longer imports `dataclasses` (which pulls in `inspect`), cutting about 50 ms from every prompt hook.

## 2026-11-08 Live Office, no workspace templates, start-up logo

Requested by the user after trying it: a request to find the logo ran a subagent that never showed in the Office, the Office was full of pre-made agents sitting offline, and new workspaces came with template agents.

- The Office shows only who is working right now (`hivemind/live.py`): the manager while the user talks to it (any manager event in the last 15 minutes), and every subagent Claude Code starts, keyed by its `agent_id`, so two Explore agents running at once get two desks. A finished subagent shows done for 8 seconds and leaves. Team agents, the Intern, workers and Claude's built-in agents (Explore, Plan, general-purpose) are all treated the same way. An empty Office says so. Desk dragging is gone because desks now come and go.
- Titles (`hivemind/titles.py`, standard library): the hook reads the `description` Claude passes to the Agent tool and picks a title: a "Role: job" prefix wins, then fixed helpers (Intern, Helper, Architect), Explorer and Planner for Claude's Explore and Plan agents, a worker's role, then keyword rules over the description and prompt (Front-end Developer, Back-end Developer, Test Engineer, Docs Writer, DevOps Engineer, Security Reviewer, Debugger, Code Reviewer, Researcher, Explorer, Developer and others), then the team agent's role, then the agent type. The PreToolUse hook queues the title; SubagentStart claims the oldest queued title for that agent type and stores it per `agent_id` in runtime.json, and every event emitted inside a subagent now carries its `agent_id`.
- MCP: `overview` lists who is working now, and a new read-only `working_now` tool returns the same list as the Office. The server's instructions and the manager's CLAUDE.local.md section ask Claude to write Agent descriptions as "Role: job" so titles come out right.
- New workspaces have no template step: the wizard, Clone from GitHub and `hm new` create empty workspaces (no agents in team.yaml). `hm init --template` still exists for anyone who wants one. Existing workspaces keep their team.yaml; those agents no longer sit in the Office unless they are running.
- Opening a workspace now refreshes Hivemind's generated files (agent files, the manager section of CLAUDE.local.md, policy.json) in the background, so an updated Hivemind reaches existing workspaces. Hand-edited agent files are left alone, with a notice.
- Start-up logo: a splash screen with the logo, name and tagline shows for 1.8 seconds over the first screen (it loads underneath), or until a key or click. The palette's "Settings: show the logo at start" turns it off; tests set `HIVEMIND_NO_SPLASH=1`.

## 2026-11-08 Killed subagents leave the Office; faster Intern lookups

From the user's Work workspace log: the manager ran the Intern in the background, the user said "stop the intern", and the manager killed it with Claude Code's TaskStop. Claude Code fires no SubagentStop for a killed agent, so the Intern stayed in the Office. The kill did produce two other signals Hivemind ignored: the TaskStop tool call, and a `<task-notification>` (status killed) delivered as a UserPromptSubmit. That notification was also logged as a user prompt, routed as complex (Opus), and cleared the user's Stop run flag.

- The hook now ends a subagent on PostToolUse of TaskStop (for an agent id it saw start) and on task notifications with an ended status (completed, killed, failed, stopped, error, cancelled, timeout). Task notifications and agent hand-backs are logged as notices, are not routed, and no longer clear Stop run.
- The Office also clears subagents on Stop run and when their Claude session ends. A killed or stopped agent shows "stopped" for a few seconds, then leaves.
- New: Stop this agent (right-click a subagent in the Office, or its details). Hivemind cannot kill a Claude subagent itself, so it records the agent id in state.json and the PreToolUse hook refuses that agent's next action with a message to stop and report; the Office drops it at once.
- Slow Intern: it was told to find "the Hivemind logo" while the file is called "Buzzing Brain Icon.png", and it ran Git Bash `find` with regexes over all of Downloads (37 s, then 21 s with the exact name), and kept going after the manager already had the answer from the user's screenshot. The Intern brief now says to use the Glob and Grep tools instead of shell find, start narrow and widen, try the file type when the name is unknown, stop as soon as it has the answer, and give up after three searches with a report. The manager section now says to do one-step lookups itself, to put every name and folder the user mentioned in the brief, to forward new details to a running helper, and to stop a background helper (TaskStop) once the answer is found another way.
- Found by the full test run: saving an Approve or Reject decision, the routing settings and the task-state snapshot used a single `os.replace`, which Windows refuses while the hook is reading the same file. A refused save meant a lost approval decision (the hook then waited until timeout). These writers now retry for up to about 3 seconds, like the other Hivemind writers.

## 2026-11-09 Office removed

Requested by the user: they no longer want the animated Office or the screen that shows it.

- Removed `tui/office.py`, the Office tab (key `0`), the `hm office` command and the dashboard's office-only mode. `hm up` in Windows Terminal and tmux now opens two panes: claude on the left, the dashboard on the right.
- The Team tab opens by default. A saved `tab: office` preference falls back to Team.
- Running subagents (the Intern, Explore, workers and any other) are now rows in the Team table, with role `subagent (<type>)` or `worker`, their model, task and latest action. They leave the table after the same linger time as before. Right-click one for Details, View current task, Stop this agent and Stop the whole run. Edit, Delete and Pause on a subagent row say to use Stop instead.
- Fixed: double-clicking a Team row never opened details, because Textual's DataTable stops the click event. The Team tab now opens details on `RowSelected` (click a highlighted row, double-click, or Enter), and ignores a second selection while the details are open.
- `live.py`, `state.live_agents()` and the `working_now` MCP tool are unchanged. The manager section of CLAUDE.local.md now calls its heading "Working now" and points at the Team tab.

## 2026-11-09 Hivemind Desktop

Requested by the user: a lightweight desktop app with an updated UI and the Hivemind logo, a built-in terminal where the real `claude` CLI still controls Hivemind through MCP, and full source control and GitHub done with buttons (no AI).

- Stack: Tauri 2 (WebView2, about 10 MB) with a React + TypeScript UI in `desktop/`, and a new `hm serve` (FastAPI) that reuses Hivemind's Python. The Rust shell only starts the server and the window.
- `hm serve` binds 127.0.0.1, needs a bearer token, checks Host and WebSocket Origin, and allows CORS only from the Tauri origin (and Vite with `--dev`). The token arrives on stdin and never goes to disk or into an environment variable, and PTY children get an environment without it, so Claude can't call the API to answer its own approvals.
- `tests/test_guardrails.py` now allows network code in `src/hivemind/server/` (loopback only, checked by a test) and lets the server import `gitclient` and `ghclient`, because it only runs them on the user's click, like the TUI.
- New `hivemind/actions.py` holds the user task actions (move, approve plan, approve or merge, request changes, notes, resolve, stop run, pause, stop subagent, resolve security). The dashboard imports `quarantine_source` from it.
- Terminals run in `hm serve` with pywinpty or ptyprocess, with a 2 MB replay buffer so a reloaded window reattaches to the same Claude. The manager terminal uses `launch.claude_args` (same model and resume rules as the TUI) and can add `--remote-control`.
- Found while testing: on Windows a `git` started by the server hung because it inherited the stdin pipe a watcher thread was blocked reading. `hm serve` now points stdin at NUL after reading the token and stops when the app's process id (`--parent-pid`) exits.
- Source control and GitHub: `gitclient` gained `log_ref`, `commit_info`, `commit_files`, `commit_file_diff`, `compare`, `compare_file_diff` and `ref_ok`; `ghclient` gained the account, repository and pull request calls. Every ref, sha and branch name is validated before it reaches git or gh, and arguments are always lists. GitHub sign-in runs `gh auth login --web` in a terminal tab, so the token stays in gh's storage.
- `hm desktop [path] [--view]` opens the app on a workspace; the app also accepts `HIVEMIND_OPEN=slug#view`, and a second launch switches the running window.
- `hm-dev check` adds the desktop typecheck and UI render tests when `desktop/node_modules` exists. CI has a `desktop` job.

## 2026-11-09 Desktop: saved chats, Notepad, terminal fidelity

Requested by the user: every workspace's Claude sessions saved and resumable, a notepad per workspace, and no ghosted or overlapping text in the Claude panel (the TUI's emulator sometimes did this).

- Past chats: `GET /api/ws/{slug}/chats` lists Claude Code's saved transcripts for the workspace (first message, start and last activity, tokens, task numbers; parsed once per file change). The Claude panel's history button (Ctrl+Shift+H) lists them; Resume restarts the manager with `claude --resume <id>`. Each workspace still resumes its last chat by default, and switching workspaces leaves the others' Claude running.
- Notepad: Markdown files in `.hivemind/notes/<id>.md` (first line `# Title`), so they stay with the workspace and out of git. Autosave while typing, Ctrl+S, preview, Send to Claude (typed into the prompt, not sent). Quick note (Ctrl+Alt+N) appends a timestamped line to `inbox.md`. Delete moves the file to `.hivemind/notes/.trash/`. Agents don't read notes unless the user sends them.
- Terminal fidelity: the PTY is created at the measured panel size instead of 120x40; output waits until the terminal can be measured (a hidden tab no longer renders at xterm's default 80 columns); resizes are sent once after a drag settles and never twice for the same size; a reconnect replays history and then nudges Claude to repaint at the current size; on Windows xterm.js runs with `windowsPty` (ConPTY and the build number from `/api/health`) so ConPTY and xterm don't both re-wrap lines. Checked with the real `claude` by resizing the window repeatedly.

## 2026-11-10 Every Claude Code permission prompt goes through the Hivemind popup

Requested by the user: whenever Claude Code needs approval for anything, Hivemind shows a popup with a short summary, Deny, Always approve this command and Approve, and plays a chime.

- Verified in Claude Code's hooks documentation: the `PermissionRequest` hook runs only when Claude Code is about to show its own permission prompt. It answers with `hookSpecificOutput.decision`: `{"behavior": "allow"}` or `{"behavior": "deny", "message": ..., "interrupt": false}`. Printing nothing leaves Claude's own prompt in place, and exit code 2 is ignored for this event.
- `on_PermissionRequest` in `hook.py` reuses the PreToolUse approval flow (`_approval`): remembered commands are allowed at once, a closed Hivemind or an unanswered popup (9 minutes) leaves Claude's own prompt, and the answer is written back in the PermissionRequest shape. Oversized edits are left to Claude's prompt instead of being denied.
- The PermissionRequest hook timeout was 10 s, which would have cut the wait short. `HOOK_TIMEOUTS` now sets it to 600 s like PreToolUse. Existing workspaces get it the next time `hm init` runs there.
- `approval_summary.py` (standard library only) turns a tool call into a one-line summary and a risk of low, medium or high using fixed rules, plus Claude's own `description` for shell commands, quoted as Claude's words. No model is called. The entry in the approval queue carries `summary` and `risk`, so the terminal UI, the desktop popup and the Review tab all show them.
- "Always approve this command" is the existing exact-match memory (`always.json`). It does not write a Claude permission rule, so no settings file changes.
- Desktop chime: a two-note Web Audio tone (`lib/chime.ts`), played once per new approval id and unlocked by the first click or key press in the window. It is a setting (`approvalChime`) with a test button. The terminal UI already had `chime()`.
- A command that PreToolUse already sent to the popup and that timed out can show a second popup through PermissionRequest. That is accepted.

## 2026-11-10 Files section views, editing, uploads

Requested by the user: in the desktop Files section, drag files in from the system, open every kind of file (code, rendered Markdown, all images), edit text files and save, and right-click a file for Open file location.

- Uploads send the file as the raw request body (`POST files/upload?path=...&overwrite=...`, `application/octet-stream`) instead of a multipart form. FastAPI would need `python-multipart` for forms, and a raw stream lets the server stop reading at 50 MB. Uploads run one file at a time so the progress toast and the replace question stay simple.
- Media is fetched with the bearer token as a Blob and shown through `URL.createObjectURL`. An `<img>`, `<iframe>`, `<audio>` or `<video>` pointing at `files/raw` can't send the Authorization header, and putting the token in a URL would leak it into logs and history. The CSP already allows `blob:` for images, media, frames and objects. Views revoke their object URLs when they change or close.
- Executable files are deliberately never launched with their default app. Binary files only get Open file location, which reveals them in Explorer, Finder or the Linux file manager. A file dropped or written into the workspace by an agent can't be started from the UI.
- Editing is capped at 2 MB (`filekinds.MAX_EDIT`). Bigger files show their first 2 MB read-only. A textarea stays responsive at that size, and the cap keeps a stray log file from freezing the window.
- Editing needs strict UTF-8. A file that decodes only with replacement characters is read-only, because saving it would replace the original bytes with U+FFFD.
- Saving keeps CRLF line endings and a UTF-8 BOM. The server sends `\n` text plus `eol` and `bom`, and converts back on write.
- Found while building the UI: `mtime_ns` (about 1.7e18) is larger than JavaScript's largest exact integer (2^53), so a number sent to the UI came back rounded and every save would have failed with 409. `files/read` and `files/write` now return `mtime_ns` as a string of digits, and `files/write` still accepts a number or a string. `tests/test_server_files.py` covers the round trip.
- A save sends the `mtime_ns` of the last read. A 409 asks Overwrite, Reload or Cancel; Overwrite resends with `overwrite: true`.
- Unsaved edits guard opening another file, closing the file, switching views or workspaces (`lib/leaveGuard.ts`, used by `setView` and `openWorkspace` in the store) and the title bar's close button. Alt+F4 and closing from the taskbar are not guarded: that needs Tauri's close-requested event and the `core:window:allow-destroy` permission, left for a later change.
- `components/ContextMenu.tsx` is a new reusable right-click menu (portal, kept inside the window, closes on Escape, outside click, scroll and blur, arrow keys). `components/Modal.tsx` now keeps Tab focus inside the dialog.
- No syntax highlighting library was added. The code view shows plain monospace text with line numbers and a language badge, which keeps the bundle small.

## 2026-11-10 Prompt sounds, bottom-left toasts and auto-approve

- The two mp3 files in `assets/` are imported by the desktop UI (`lib/chime.ts`) and play through `HTMLAudioElement`. The prompt-finished sound is driven by the latest `stop` event for the open workspace (`components/FinishWatcher.tsx`); the first load only sets a baseline so reopening the app stays silent.
- The CSP gains `media-src 'self' data: blob:`, `frame-src blob:` and `object-src blob:` for the file viewers, and Vite may read `../assets`.
- `hm auto-approve on|off|status` writes `~/.hivemind/auto-approve.json` with an expiry. The hook checks it before the remembered-commands list. It covers PreToolUse approvals and PermissionRequest prompts. Policy denials are not lifted. The command is blocked for agents by the existing `hm` allow-list, so only the user can turn it on.
- `reveal.py` starts the file manager by absolute path from `safe_which()` with an argument list (`explorer /select, <path>` on Windows, `open -R` on macOS, `xdg-open` on the parent folder on Linux).

## 2026-11-10 Only GitHub-related actions get a Hivemind popup

Requested by the user: too many approval questions. Outside GitHub, Hivemind follows Claude Code's own safety verdict. The user chose "follow Claude's verdict" over "approve everything".

- `policy.py` still returns an `Approve` reason for every rule it always had. `hook.py` `on_PreToolUse` now opens a popup only when `github_related(tool, tin)` is true. Otherwise the reason is dropped and the call continues to Claude Code's normal permission flow (the hook gives no decision).
- GitHub related means: the `gh` CLI, github.com and related hosts or tokens in a command, URL or search, git remote operations (push, pull, fetch, clone, remote, ls-remote, submodule), tools whose name contains `github`, and files under `.github/`. Local git work (commit, branch, merge, rebase, reset) is not GitHub related and is no longer gated by Hivemind.
- Hard blocks (plain denials such as the permission-bypass block, the locked approval queue and task status rules) are unchanged and never become popups.
- Prompts Claude Code itself raises still reach the popup through the PermissionRequest hook, for GitHub and non-GitHub actions alike.
- Non-GitHub installs, network commands, secrets, settings files, branch creation, history rewrites, writes outside the workspace and worker file scopes now rely on Claude Code's own permission rules and prompts.

## 2026-11-10 Shells on the Team view, the update button and Opus as the manager default

Requested by the user: see every shell the Claude session runs (Metro, workers, databases, emulators) on the Team side with a title, view and close them, add an Update Hivemind button next to the notifications bell that runs the update and restarts the app, and make Opus at high effort the default manager.

- Verified in this session: a background Bash or PowerShell call's PostToolUse `tool_response` carries `backgroundTaskId`, plus `timedOutAfterMs` when a foreground command moved to the background. Claude Code writes the output to `<temp>/claude/<project hash>/<session id>/tasks/<id>.output` and stops a task with the TaskStop tool (`task_id`).
- Hivemind can't learn a shell's process id from Claude Code. On Windows, background Bash runs as `bash.exe` under `claude.exe`, and PowerShell commands pass their script through an environment variable, so matching command lines doesn't work. The process that still holds the output file open is the shell, so Hivemind asks the OS who holds it: the Restart Manager on Windows (it also gives start times), `/proc/*/fd` on Linux and `lsof` on macOS. A live test confirmed `bash.exe` and `sleep.exe` were found for a running shell, none after it ended, and that killing them ended the command for Claude.
- Holders that started more than 10 seconds before the shell are ignored. That drops `claude.exe` (which also holds the file) and a process that reused an old id. Processes named `claude` and the server itself are excluded too.
- Shell records live in `.hivemind/shells/` (already under the excluded `.hivemind/`), one file per shell, written atomically.
- The updater runs detached so it survives the app closing: `CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW`, plus `CREATE_BREAKAWAY_FROM_JOB` when the job allows it. `hm serve` exits with the app (`--parent-pid`), so a child that stayed in its tree would die before the install. Only one update runs at a time (409), and it is refused with 412 when there's no source checkout or `pnpm`.
- `hm-dev desktop-update` now renames the running exe aside before `tauri build` instead of closing the app first, so the build (several minutes) doesn't interrupt work. If the rename fails it falls back to closing the app before the build. A failed build restores the old exe.
- `ManagerConfig.model` defaults to `opus`. Existing workspaces keep the model written in their `team.yaml`; the new Use Opus / Use Sonnet button on the Manager card (`POST /api/ws/{slug}/manager/model`) switches it. Agents still can't run `hm manager`.

## 2026-11-11 Watcher and agent waves

Task 1, plan `.hivemind/plans/0001-watcher-and-agent-waves.md` (revision 3). Two features, both inside Claude Code with no API calls and no extra cost:

- The watcher (`watch.py`) is rule-based code in the hook. It notices when an agent repeats a failing call (R1 `repeat_fail`), redoes the same edit (R2 `edit_loop`), edits outside its files (R3 `out_of_scope`) or gets a connection error because a background service it started has stopped (R5 `shell_exit`). It writes a note, and the hook adds the note to that agent's next tool result. A read-only Haiku helper, `watcher`, reads what a stuck agent did when the manager runs it, and the hook turns the `NOTE` lines in its report into notes.
- Waves (`waves.py`, `wavejournal.py`) run a big dev task's approved plan as groups of parallel one-job workers. The plan lists units in a `hivemind-waves` block; Hivemind groups them by dependency, spawns one worker per unit limited to its files, and starts the next wave only after every unit's check passed, the wave check passed and a review worker said PASS. A failed unit gets one retry, then the manager escalates to the user. No branches or worktrees.
- At the user's request, waves are always on for dev tasks, and the planner always writes a `hivemind-waves` block (a task that is one job gets one unit). The planner brief (`PLAN_SPEC` section 13) holds the whole block format, and the manager sends a plan without a block back to the planner.

### Claude Code facts

Checked in the hooks documentation (code.claude.com/docs/en/hooks) on 2026-11-10:

- `additionalContext` is accepted by PreToolUse, PostToolUse, PostToolUseFailure and PostToolBatch (added next to the tool result), UserPromptSubmit (next to the prompt), SessionStart and SubagentStart (at the start of the conversation), and Stop and SubagentStop. Claude Code wraps it as a system reminder and caps each string at 10,000 characters. Hivemind keeps its own text for one event under 9,000.
- PostToolUse answers with `{"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": "..."}}`.
- PostToolUseFailure input has `tool_name`, `tool_input`, `tool_use_id`, `error`, `is_interrupt` and `duration_ms`, and its output accepts `additionalContext`.
- SessionStart `source` is one of `startup`, `resume`, `clear`, `compact` and `fork`.
- PostToolUse fires concurrently for parallel tool calls.
- Hook input inside a subagent carries `agent_id` and `agent_type`.
- From this workspace's `events.jsonl` (17 `tool_error` events): a Bash or PowerShell command that exits non-zero fires PostToolUseFailure, not PostToolUse. R1 and the wave check journal read both events.

Not verified yet. These are live checks for the user and the manager (plan steps 1.12 and 3.8, logged as `! needs you` in task 1):

- V1: whether PostToolUse `additionalContext` from a hook call inside a subagent lands in that subagent's own context.
- V2: whether `additionalContext` returned for a UserPromptSubmit that carries a `<task-notification>` reaches the manager.
- V3: whether Claude Code sends a task-notification when a background Bash shell ends. R5 does not depend on it.
- V4: whether SessionStart `source: compact` `additionalContext` reaches the model after compaction. The docs say it does.

### Where the files live

Watch and wave files stay in the workspace (`.hivemind/watch/`, `.hivemind/waves/`), not in `~/.hivemind/` like the approval queue. The approval queue grants permissions; notes only advise, wave state gates the manager's loop, and the final gate is still the user's Review. In the workspace they show in the Files tab and on the hub, and workspaces stay separate. Notes are one JSON file each, because delivery needs per-note ids, expiry and exactly-once claiming while several hooks run at once: a hook claims a note with one atomic `os.replace` and needs no lock. A shared Markdown file per agent would need a locked read-modify-write on every tool call.

### Hard denies before every Approve

The decision of 2026-11-10 drops an `Approve` reason unless the action is GitHub related, so anything that must be enforced has to be a plain-string deny, and `Policy.check` returns the first result it reaches. Before this change most hard denies in `_check_command` ran after `Approve` returns, so a command that started with something needing approval (an `npx` call, an install) and then wrote into a locked folder got the dropped Approve instead of the deny. `_check_write` had the same problem: UNC paths, Windows name tricks and `\\?\` long paths returned an Approve before the locked check, and the locked and protected comparisons were case-sensitive.

- `_check_command` now runs `_hard_denies` first: `HIVEMIND_AGENT`, the `hm msg send` sender check, the hook-run rule, writes into locked folders, the `.hivemind` cd rule and the `hm` rules. The Approve-only rules after it are unchanged.
- `_check_write` calls `_locked_target` before anything else. It strips `\\?\`, `\\?\UNC\` and `\\.\` prefixes, joins relative paths with the working folder, runs `normpath` (so `x/../` and `/./` are gone), and then, for both the path and its resolved real path, turns slashes forward, collapses repeated slashes, trims trailing dots and spaces from each segment and casefolds. It matches `/.hivemind/(approvals|watch|waves|workers)` followed by `/` or the end of the path, so a file created in place of a locked folder is refused too. Real paths cover junctions and 8.3 short names.
- `.hivemind/workers/` moved from the protected folders (an Approve, which is dropped) to the locked folders (a hard deny). Worker manifests hold a worker's file scope, the review role's `no_edit` flag and the result the wave fold falls back on, so an agent must not be able to write them.
- In commands, `path_text` removes quote characters, collapses repeated slashes, `/./` and `<segment>/../` before `LOCKED_CMD_RE` looks for a locked folder. A command counts when it writes (a write verb, inline code or any program that is not a known reader). A text mention of a locked folder next to a write verb, for example in a task log line or a commit message, is denied too, because the filter cannot tell a mention from a target. The agent rewords it.

### Hook-run rule and runner flags

Agents cannot run Hivemind's hook or its modules directly. The rule looks only at program starts: `_program_start` skips environment assignments, wrappers and runner words (`uv`, `uvx`, `pipx`, `run`, `tool`, `exec`, `call`, `start`, `x`, `--`, `/c`, `/k`), and after `uv`, `uvx` or `pipx` it skips their flags, including the value of `--with`, `--python`, `--from`, `-p`, `--project`, `--directory` and the other value flags. `_python_target` reads Python's short options the way Python does, so `-m` joined to other flags or to the module name is found. Denied: `hivemind-hook` as the program, `python -m hivemind.<anything>` and `uv run -m hivemind.<anything>`, and `python -c` code that imports `hivemind`. Because only program starts are read, `git diff -- src/hivemind/hook.py`, `uv run ruff check src/hivemind/watch.py`, `cat`, `rg` and `uv run pytest` on Hivemind's own source stay allowed.

Known false positives: `_segments` splits on `;`, `&`, `|`, `(`, `)`, newlines, `then` and `do` even inside quotes, so a commit message that puts one of those next to a hook command or a cd into `.hivemind` can be denied. The agent rewords the message.

The runner fix: `_segments` used to take the token after `env -u` as the program, so `env -u NO_COLOR uv run pytest` was read as a program called `NO_COLOR`. For `env`, the flags `-u`, `--unset`, `-C` and `--chdir` written without `=` now also skip the next token. The `hm` rules use the same program-start logic, which closes the old gap where `uv run hm worker` was not seen as `hm worker`.

### The .hivemind cd rule

Agents cannot change into `.hivemind` itself or a locked folder, or into anything under `.hivemind` when the same command also has a `..` segment or names a locked folder after a slash. `cd`, `pushd`, `chdir`, `Set-Location`, `sl` and `Push-Location` are read, with PowerShell flags such as `-Path` skipped, and so is `env -C` or `--chdir`. Work in `.hivemind/wt/<id>` and `.hivemind/refs/<x>` keeps the verdict it had before (`test_cd_into_worktree_and_refs_keeps_todays_verdict` recorded those verdicts before the change), because the generated prompts tell agents to work in their worktree. Agents read `.hivemind` with the Read tool or with `ls .hivemind/...` from the workspace root.

### Watcher advice and plain notes

The manager never copies watcher text into a shell command. An earlier revision had the manager relay advice with `hm watch note <target> '<text>'`, and a single quote inside the advice could end the quoted argument and start a second command. Now the hook reads the watcher's report on its SubagentStop:

- It runs only when `watcher` is the generated helper (no team agent has that id), and also while the watcher is turned off, because the manager asked for the advice.
- It reads at most 20,000 characters after `strip_hidden` and takes up to 5 lines matching `NOTE <target>: <advice>` before the `SUMMARY:` line. A line over 600 characters is dropped, not cut, and extra lines are dropped.
- A target must be `manager`, `intern`, `ask`, `architect`, a team agent from `policy.json`, a `w-` worker whose manifest exists, or `<stem>/<unit>` for a unit of an active wave. Anything else, including `watcher`, is dropped and the manager gets one note about it.
- Each text goes through `scan_text`. Flagged text is not queued; the hook writes a `security.jsonl` entry and tells the manager it withheld a note.
- `<stem>/<unit>` advice is written to that wave's journal as an `advice` entry, which the unit's next brief includes, and to the unit's running worker if there is one.

`hm watch note` stays for the manager's own short notes. It, and any `hm wave` command with `--note` or `--reason`, is denied when the command has `;`, `&`, `|`, `<`, `>`, `(`, `)`, `$`, `%`, a backtick or a newline anywhere in it. `%` is there because `cmd /c` expands `%VAR%`. The manager writes plain sentences in single quotes. When the command cannot be parsed into tokens at all, a raw match on `hm watch note` applies the same rule.

### What command rules can and cannot stop

The hook-run rule and the manager-only command rules slow an agent down but cannot stop it. An agent that writes a script and runs it gets around them, because the command filter is a denylist. The real protection is the set of locked folders: the user-only state lives in `.hivemind/waves/`, `.hivemind/watch/` and `.hivemind/workers/`, which the edit tools cannot touch by any path form. A script can still write them, which is the same documented gap as for every control file. The final gate stays the user's Review.

### Delivery

- Notes are delivered on PostToolUse and PostToolUseFailure for every tool, including `Agent` and `Task` (so the manager gets notes when a worker returns), on UserPromptSubmit and task notifications for the main session, on SubagentStart for notes waiting for that agent type, and never on PreToolUse. PreToolUse carries Hivemind's permission decisions, and a note belongs next to the tool result the agent is reading.
- SessionStart with source `compact`, `clear` or `resume` in the main session gets the wave reminder only. UserPromptSubmit gets the notes and the wave reminder after the routing note, or alone when routing is off.
- One call delivers at most 2 notes and 1,500 characters including the header, oldest first. A rule note from the same call goes first and is queued only if it does not fit. The first note is always taken, cut to fit, so a long note cannot block the queue.
- Limits: the same rule and fingerprint fire at most twice per agent instance and at most once per 15 minutes; at most 3 rule notes per agent instance per 10 minutes; at most 20 notes per inbox (the oldest is dropped); notes expire after 30 minutes; the same text cannot be queued twice in one inbox. SubagentStop expires the notes for that agent instance (and its type, for a `w-` worker) and deletes its detection state.
- All note text goes through `hook.redact` before output and logging.
- `watch.SUBAGENT_DELIVERY` is `both` until V1 is checked: rule notes for a subagent go to it, and a copy goes to the manager, scanned first and withheld if the scanner flags it. That way a note still reaches someone if subagent delivery turns out not to work. `agent` (after V1 confirms delivery) copies only R1 notes for wave workers, and `manager` (if V1 fails) sends subagent rule notes only to the manager. Notes from the manager and from the watcher's report are never copied back to the manager.
- The watcher is on by default. The user turns it off with the switch in the Team view's Waves section (or the palette command "Turn the watcher on or off"), or with `HIVEMIND_NO_WATCH=1`. The wave journal does not depend on it and keeps working.
- Budgets in `tests/perf/test_budgets.py`: under 2 ms for a read-only call, under 8 ms for a command or edit, and under 10 ms added to a whole hook round trip.

### The review gate

A wave passes when every unit is done or skipped, the wave check (if set) passed after the last change, and, with `review: required`, the latest review spawned after the last change said `VERDICT: PASS`. "The last change" (`last`) is the newest of the wave's start, unit stop times, manual done times and edit entries. Check and verify runs do not change files, so they never move `last`; a review stays valid while the reviewer or the manager runs checks. Checks run by a review worker are journaled with `review: true` and ignored by the fold. A unit counts as done only when Hivemind sees a passing run of its check, from the workspace root and not in the background, after its worker stopped and after its last edit.

A failed review lets the manager retry the done units it names. After two reviews (`review_limit`) or a unit that used all its attempts, the manager escalates. Only the user resumes a blocked wave, with Resume in Hivemind Desktop, which gives every blocked unit one more attempt and the wave one more review. The user's Retry, Mark done and Skip also clear the escalation. These stay user-only because they lift the gate the manager is held to. The CLI has no resume and no forced done; see "Review fixes, round 3".

### Cut from the plan, and why

- R4, a registry of failed approaches matched in the hook: left to the Haiku watcher, which reads task Logs and memory logs. Matching free text on every tool call would be slow and noisy.
- Periodic shell polling: the hook runs only on events, and Hivemind never polls faster than once a second. R5 uses the connection error as its trigger and reads the shell's status once.
- A stale check inside the hook: `hm wave status`, the desktop and the prompt reminder report stale and overdue attempts instead, so tool calls stay fast.
- Config knobs: `.hivemind/watch/config.json` holds only `enabled`. Every limit is a constant in `watch.py`.
- Wave plans from YAML or JSON files, or any source other than the task's plan Markdown: the waves come from the plan that was reviewed and approved.
- The edit throttle from revision 1: the journal records every edit, so the fold always knows when a unit changed after its check.
- A TUI Waves view and MCP tools for waves and watch.

### Differences from the plan accepted during the build

- The manager section can pass its 14,000-character budget, but only with 6 agents that have long purposes plus `approve_plans` and caps. Follow-up: shorten the wording, never the rules.
- Skip returns 409 on a cancelled or done plan. Cancel returns a `message` next to `running`. A done note that is only whitespace returns 422.
- `GET /watch/notes` returns `pending` as a count and the notes newest first.
- Unit rows in the Waves panel have right-click menus, the Resume banner shows on any blocked plan (with a fallback reason when nothing was escalated), and the watcher switch reads its state from `GET /watch/notes?limit=1`.
- The review worker's Bash check reads tokens instead of one regex: write programs, git writes, formatters, `--fix`, `--write`, `sed -i` and redirects into files are denied. `2>&1` and redirects to `/dev/null` or `NUL` are allowed, and a commit message that only mentions a formatter is not denied.
- `hm wave next` adds watcher advice to first-attempt briefs too, not only to retries.
- Unknown keys in the waves block or in a unit are errors.
- `hm wave load --replace` moves the old journal and its full marker to `waves/archive/` with the state.
- A `dropped` line in `watch/log.jsonl` can also have reason `cleared` (from `hm watch clear`).

### Review fixes

The final review found ways around the hard denies and a few fold and lock bugs. Every fix is a plain-string deny or a code change, with no new popups.

- Shell wrappers: `_nested` reads the code argument of `bash`, `sh`, `zsh` and the other POSIX shells (`-c` and joined flags such as `-lc`), `powershell` and `pwsh` (`-Command`, `-c`, `-File`, a bare script), `cmd` (`/c`, `/k`, `/r`), `wsl` (`-e`, `--exec`, `--`) and `busybox`, and applies the `hm` rules, the hook-run rule, the sender rule and the cd rule to it, three levels deep. Deeper nesting is denied. `-EncodedCommand` and every prefix of it (`-e`, `-ec`, `-enc` and so on) is denied outright.
- Raw fallback: when the text matches one of the removed user-only `hm` commands, or, for anyone but the manager, a manager-only one, the command is denied unless every quote-aware segment is a known reader, `echo`, `printf`, `Write-Output` or a plain `git` call, and the text has no backtick or `$`. This catches `echo ... | bash`, `eval`, `python -c` with `subprocess` and command substitution in a commit message, while `rg`, commit messages and task logs that mention those commands still run.
- Locked folders in commands: a command that writes and names an 8.3 short name (`HIVEMI~1` or any other `NAME~N`) is denied. `path_text` trims trailing dots and spaces from each segment. A path segment starting with `.hiv` or `hivemi` that holds `*`, `?`, `[`, `{`, `$` or `%` is denied when the command writes, and so is a wildcard pair that could expand to `.hivemind/<locked folder>`. `find` write actions (`-delete`, `-fprint*`, `-fls`, `-exec`, `-ok`), `yq -i`, `tree -o` and `sort -o` count as writes, and `jq` followed by a redirect already did. A shell's code now counts as a reader when everything inside it is a reader, so `sh -c "ls .hivemind/waves"` still runs.
- Wave fold: a `worker_stop` counts only when its `agent_id` matches the first `worker_start` for that worker. A stop with no start counts only for the failure outcomes (`not_simple`, `killed`, `unused`), which covers workers that never started. A review verdict counts only when the worker's manifest is a review manifest (`kind: review`); otherwise the review folds as "stopped without a verdict". A stop read from a manifest is dated one second after its whole-second `finished` time, so a check in that same second never counts as after the stop.
- Review worker (`no_edit`): interpreters, `python -c`, Python scripts, `uv run` scripts, package managers, build tools, PowerShell write cmdlets and their aliases (`sc`, `ac`, `ni`, `Out-File`), `dd of=`, `patch`, `install`, `ln`, every `cp` and `mv` form, archive tools and shell-wrapped git writes are denied. Allowed: read-only commands, `pytest` (`python -m pytest`, `uv run pytest`), test runs of package managers and build tools (`npm test`, `cargo test`, `go test`, `pnpm run test:*`, `tsc --noEmit`), and the exact unit checks and wave check recorded in `active.json` for the worker's own wave, matched by hash.
- Watch notes: a claimed note's mtime is set right after the `os.replace`, so another hook's stale-claim sweep cannot delete a note that sat in the inbox for a while. A claimed note that cannot be read (for example while another process holds the file on Windows) is read again up to three times before it counts as malformed. The note header names its sources: "Hivemind's hook rules (no AI)", "the manager (an AI agent)" or "the watcher helper (an AI agent)". Manager copies keep the source of the note they copy.
- Locks: a lock file holds a random token, and release removes it only while the token is still there. Breaking a stale lock takes a `.break.lock` guard and rechecks the lock's mtime and content before removing it. `write_active` holds a workspace-level `active.lock` and keeps the previous entry for a plan whose state file cannot be read.
- Wave commands: `hm wave next` refuses a blocked or escalated plan before wave 1 starts. `hm wave fail` refuses a unit outside the current wave and a cancelled or done plan. A unit that never started keeps the wave running, and the status tells the manager to escalate.
- The desktop Team view shows "none" instead of a dash for an empty task or activity.
- Abbreviated options: every `hm` parser sets `allow_abbrev=False` (one `Parser` class, which `add_subparsers` passes on), so `--fo` no longer expands to `--force` and `--no` no longer expands to `--note`. The policy also treats any token whose part before `=` is at least 3 characters and a prefix of `--force` as `--force`, and the same for `--note` and `--reason`. `hm watch list` with `--agent` given more than once is denied, because the policy read the first value and argparse uses the last.
- Shell escapes: Bash treats `\` as an escape and PowerShell treats the backtick as one, so `h\m`, `` h`m ``, `res\ume` or `--forc\e` reach the real command unchanged. The raw `hm` patterns, `LOCKED_CMD_RE` and the wildcard check now also run on the text with backslashes, backticks and quotes removed, and on the text with only backticks removed (so PowerShell paths keep their separators). `hm` subcommands and flags are compared after the same removal, and a program token that is `hm` once those characters are gone counts as `hm`. The quoted-segment exemption for commit messages and log text stays.
- `Start-Process` and `saps` with an `hm` or `hivemind` target, given as the first argument or with `-FilePath`, get the `hm` rules on their `-ArgumentList` or remaining arguments.
- Writes into `.hivemind` itself: a command that writes (not a known reader, or a git write) and names exactly `.hivemind` or `.hivemind/` as an argument or option value (`tar -C`, `--directory=`, `unzip -d`, `7z -o`, `Expand-Archive -DestinationPath`, `git -C .hivemind clean`, `rm -rf .hivemind`) is denied.
- Fewer false denies on reads: `uniq`, `cut`, `tr` and the PowerShell pipeline cmdlets (`Select-Object`, `Where-Object`, `Sort-Object`, `Measure-Object`, `ConvertFrom-Json`, `ConvertTo-Json`, `Format-Table`, `Format-List`) count as readers. A script block in one of those cmdlets that names a write cmdlet or alias makes it a writer. `sed` without `-i`, `-f` or a `w`, `W` or `e` command, `python -m json.tool` without an output file, and `git log`, `show` and `diff` without `--output` count as reads. For the locked-folder rule a redirect counts as a write only when its target could reach `.hivemind` (it names it, uses a short name, a wildcard or a variable), read from the unquoted text, so `jq ... > /tmp/x` on a wave file runs. The Approve rules after the hard denies still see every `>`.
- Short names: only a short name that can be `.hivemind` (`HIVEMI~N` or the hashed `HIxxxx~N` form) or a short name directly under `.hivemind/` is a hard deny for a command that writes. Text arguments of `echo` and similar, and tokens with spaces, are not read, so a short name in quoted text and `cp PROGRA~1/x src/x` run. Other short names keep the Approve.
- Wave Reviewer (`no_edit`): `-C`, `--dir`, `--filter`, `--prefix` and `-F` values are skipped before reading a package manager's command, so `pnpm -C desktop typecheck` and `pnpm --dir desktop exec vitest run` run. Denied for no-edit workers: `[IO.File]` and `[IO.Directory]` write methods and `IO.StreamWriter`, text editors (`vim`, `vi`, `nvim`, `ed`, `ex`, `emacs`, `nano`), snapshot updates (`--snapshot-update`, `--update-snapshots`, `-u` or `--update` for `vitest`, `jest`, `hm-dev`, `pytest` and package-manager test runs), `git notes` other than `list` and `show`, and `git branch` that creates, deletes, renames or copies a branch.
- `watch._sweep_claims` drops a claimed note that has sat past the stale limit and logs it as dropped. It no longer puts the note back for another delivery.
- Follow-up, not fixed here: write tools from third-party MCP servers are not checked against the locked folders.

### Review fixes, round 3

The third review showed that a text filter cannot keep the user-only `hm` commands away from agents. An agent can clear `CLAUDECODE` (`env -u`, `VAR=`, `unset`, `Start-Process -UseNewEnvironment`), hide a subcommand behind `--`, spell it with ANSI-C quoting (`$'resum\145'`), split it with a line continuation, or build the program name at run time (`& ('h'+'m')`). Each fix invites the next bypass, so the commands are gone instead.

- The user-only actions are in Hivemind Desktop only. The CLI has no `wave resume`, no `--force` on `wave done` and no `watch on` or `watch off`; argparse rejects them with exit code 2, whatever the spelling. The manager's normal `hm wave done <task> <unit> --note` still works. The `CLAUDECODE` check is gone, since nothing is left for it to guard. Desktop actions go through `hm serve`, which needs a bearer token that agent shells never get, so the token is the boundary. The user said they use Hivemind Desktop and not the terminal, so nothing they use is lost.
- The policy still denies the removed words and gives "Only the user can do this, from Hivemind Desktop.", so an agent learns where the action lives instead of getting an argparse error.
- Watcher switch: `POST /api/ws/{slug}/watch/enabled` with `{"enabled": true|false}` (a strict boolean) calls `watch.set_enabled` and returns `{ok, enabled, message}`. When `HIVEMIND_NO_WATCH=1` is set for the server, `enabled` stays false and the message says so. The Team view's Waves section shows a switch with a word and a symbol ("● Watcher on" or "○ Watcher off"), asks before turning the watcher off, and turns it on without asking. The palette has "Turn the watcher on or off".
- `hm` rules read the subcommand words after skipping `--` and option tokens, and the value after `--theme`. `hm wave -- next`, `hm -- worker spawn` and `hm --plain wave next` get the same manager-only rules as the plain forms, and `hm --plain task log` is no longer denied as an unknown subcommand.
- Line continuations: backslash-newline and backtick-newline are removed from every text variant the locked-folder rule reads, in `path_text`, and in each token before the bare `.hivemind` check, so `cp x .hivemind/w\<newline>aves/a` is denied. The text with backslashes turned into `/` is kept as one variant, because a real path can end in `\` before a newline.
- Dot segments: `path_text` collapses a trailing `/.`, `/./` and a trailing `/` at the end of a path, so `unzip x.zip -d .hivemind/.` and `git -C ./.hivemind/. clean -fdx` count as writes into `.hivemind`. `../` and drive roots such as `c:/` are left alone.
- Known limit: a path the command builds at run time (string concatenation in Python or PowerShell, `Join-Path`, or a script written and then run) can still reach the locked folders, because the filter reads only the command text. The fold's `agent_id` check stops only careless forged worker stops. So the wave gate is a quality gate for the manager, not a security boundary, and the user still approves the task in the Review tab.
- Accepted false deny: a write command that copies a wave file out, such as `cp .hivemind/waves/0001-x.json /tmp/backup.json`, is denied, because the locked-folder rule reads any write command that names a locked folder. Reading the file and redirecting the output elsewhere works.

## 2026-11-11 Agents can read all of Hivemind's state

Task 3. The user asked that every agent can see everything Hivemind is doing, after the manager's `ls .hivemind/watch/inbox 2>&1; cat .hivemind/watch/config.json 2>&1` was hard-denied with the locked-folder message.

Root cause: `_segments` split commands on every `&`, including the one in `2>&1`. The command became the segments `ls .hivemind/watch/inbox 2>`, `1`, `cat ... 2>` and `1`. `1` is not a known reader, so `_only_readers` said the command writes, and the locked-folder rule denies any writing command whose text names a locked folder. The `;` chain was fine. The same thing happened to `| Out-Null` (not a reader), `|| echo none` (`echo` was not a reader), `git status` (not in the git read list) and a leading `cd "<workspace>" &&` (`cd` was not a reader).

- Reads: every agent and tier may read anything under `.hivemind/`, the locked folders and `ui-heartbeat`, `security.jsonl`, `events.jsonl` and `state.json` included. The Read, Grep and Glob tools were never denied there; only the boundary and secrets checks apply to them. The chat tier still cannot run commands at all, which is a separate rule.
- `_segments` removes file-descriptor duplication (`2>&1`, `>&2`, `*>&1`, `2>&-`) before it splits, so `&` there is no longer a separator. `_redirect_targets` reads Bash's `>&file` (a word that is not a number or `-`) as a redirect into that file, so `jq . a >& .hivemind/waves/x` is a write.
- Readers added: `Out-Null`, `Out-Host`, `Out-String`, `echo`, `printf`, `Write-Output`, `Write-Host` and `git status`. A `cd`, `pushd`, `chdir`, `Set-Location`, `sl` or `Push-Location` counts as a reader when its one target has no `$`, `%`, `*`, `?`, `[`, `{`, backtick or `~`, no `..` segment, is not `-`, and has no `.hiv` even with its slashes removed (Bash turns `.h\ivemind` into `.hivemind`). So `cd "<workspace>" && cat .hivemind/watch/config.json` reads, and any cd that could land in `.hivemind` keeps today's strict verdict. Changing into `.hivemind` stays denied by the cd rule.
- The no-edit review worker may run `python -m json.tool` without an output file.
- Writes stay hard-denied exactly as before: the edit tools by every path form, and commands that write (a write word, inline code, a program that is not a known reader, or a redirect whose target could reach `.hivemind`) and name a locked folder. A reader whose output goes into a locked folder (`cat a > .hivemind/watch/x`, `ls 2>&1 > .hivemind/waves/x`, `Get-Content a 2>$null > .hivemind\workers\w.json`) is still a write. The reason is unchanged from task 1: these folders hold the approval queue, the watcher's state, wave state and worker manifests, so an agent that could write them could forge an approval, a wave result or a worker's file scope and review flag. The user asked for reads only.
- The deny message now says so: "agents can read Hivemind's folders but cannot change the approval queue, the window heartbeat, the watcher, wave state or worker manifests."
- Plain-text values: the quoted values of `--brief`, `--note`, `--reason`, `--goal` and `--criteria` on an `hm` command (`hm` first in its segment, after plain `VAR=value` assignments or `uv run` and its flags) no longer count as paths for the locked-folder, short-name, `.hivemind` root and cd rules, when the rest of the command is readers only (no write word, no inline code, no redirect that could reach `.hivemind`). `hm worker spawn --brief '...'` that mentions `.hivemind/waves` and the waves block now runs for the manager; non-managers are still refused by the `hm worker` rule. The value is removed only when both shells read it as one literal: a whole `'...'` or `"..."` token (or `--flag='...'`), and the scrub is skipped for the whole command when it has a backtick or `#` outside single quotes, `$` or a trailing backslash inside double quotes, a backslash before a quote, `<<`, `$'`, `$"`, `@'`, `@"` or a typographic quote (PowerShell treats `‘’“”` as quotes). Tests cover each of these escapes.
- Git commit messages are not scrubbed. The brief asked for it, but it also asked that every existing deny test passes unchanged, and `test_mentioning_a_locked_folder_with_a_write_verb_is_denied` requires `git commit -m "docs: .hivemind/waves format"` to be denied. `git commit` writes, so it falls under "unless the same command also writes". Left for the user to decide.
- MCP: two read-only tools. `waves` lists every wave plan (`waves.summaries`) or, with `stem`, shows one plan through `waves.view` and `waves.status_text`, the same functions `server/waves_api.py` uses; the stem must match `waves.STEM_RE` or the tool answers "That isn't a wave id.". `watch_notes` returns whether the watcher is on, how many notes wait for delivery and the recent notes (`watch.list_notes`), filtered by `agent` (checked against the server's agent pattern) or `stem`, oldest first. Both use the session's workspace and no other, are refused outside a workspace unless `hm connect --outside read` allows reads, carry the untrusted-text note and write nothing. The 2026-11-11 watcher entry had cut MCP tools for waves and watch; these are those tools, read-only.

## 2026-11-11 Developer workers run on Opus

The user asked that developers run on Opus, not Sonnet. The Front-end Developer, Back-end Developer, Test Engineer, DevOps Engineer and Data Engineer roles, and any custom role built from an unknown title, now default to `opus`. `workers.pick_model` returns `opus` with the reason "developers run on Opus" for every role that can edit and whose role model is `opus`, whatever the brief's size or file count. An explicit `--model` (or a unit's `model`) still wins, and the daily caps still step a worker down when Opus is over its cap. Docs Writer (Haiku, Sonnet for larger jobs), Researcher (Sonnet), Security Reviewer (Opus) and Wave Reviewer (Sonnet) are unchanged. The manager section and the planner's waves rules say the same: implementation from an Opus plan runs on Opus, and units that write code set `model: opus`.

## 2026-11-11 Audit fixes (task 4)

Task 4 fixed the 20 findings of the Ponytail audit. The plan is `.hivemind/plans/0004-fix-the-20-ponytail-audit-findings.md`.

- Shared lock: `src/hivemind/filelock.py` replaces the wave lock code and is used by every writer of a shared file. There is one lock file per workspace and family in `.hivemind/locks/`: `tasks`, `runtime`, `state` and `security`. A lock is an `O_EXCL` file holding a token, reentrant per thread and path, and a lock older than 30 seconds is broken. `tasks` may be taken before the others; `tasks` is never taken while holding another lock. No lock is held across an approval wait, a git merge, or a network or subprocess call.
- Lock timeouts: user actions (server, Desktop, `hm`, MCP) wait 3 seconds and then answer "Hivemind is busy saving another change. Try again in a moment." (409 from the server). Waves keep their 5 seconds. The hook waits 0.25 seconds, skips the task sync or the channel check when the lock is busy and logs it, and saves `runtime.json` and `state.json` without the lock rather than lose its own update. The hook still exits 0 in every case.
- Locks folder: `.hivemind/locks/` is a locked folder, so an agent can't create a lock to block the user or delete one the user holds. Agents' own `hm task` and `hm msg send` processes still take locks, because the policy reads the command text, not the files `hm` writes.
- Rejected for locking: `msvcrt.locking` and `fcntl.flock` (different semantics per OS and per process versus thread, and the `O_EXCL` design already has tested stale handling), one lock for the whole workspace (the hook would wait on user actions that never touch `runtime.json`), and blocking the hook until a lock frees.
- Atomic writes: `src/hivemind/atomicio.py` writes a unique temporary file and renames it over the target, retrying while Windows holds the target. The hook, workflow, approvals, workers, shells, routing, caps and `store/files.write_text` use it, so a reader never sees half a file. Each caller keeps its own error behavior (the hook logs and never raises, workers stay silent, the rest raise).
- Security resolutions: `security.jsonl` stays append-only. What the user did with an entry is kept in `.hivemind/security-resolved.json`, keyed by a stable id (the entry's `ts` reduced to letters and digits, then a hash of the stored line). Ids survive rotation and truncation, and resolving drops ids no longer in the log. Reads go through `securitylog.load`. The API returns `id` and `index`, and the resolve route accepts either. `security-resolved.json` is a protected file for agents, like `security.jsonl`.
- Task snapshot cache: `taskstate.json` keeps a `_stat` key with `[mtime_ns, size]` per task file, so the hook skips unchanged files. A file modified in the last 2 seconds is never trusted and is read again. `runtime.json` keeps `channel_stats` for the channel files in the same way. A same-tick rewrite can't hide a forged edit or a forged sender.
- Chat tier: the chat-tier write check runs in `_check_write` right after the locked-target check, ahead of the later write rules, and allows only a file directly inside `.hivemind/channels/`. Odd path forms (UNC, short names, trailing dots or spaces, stream names, junctions) are refused.
- GitHub popups: a GitHub-related call pops up when the policy had no objection, not only when the policy asked. Web searches are left out (a query that mentions GitHub does not reach GitHub), and so are read-only shell commands (`grep -r github.com src` does not prompt). A hard deny is never turned into a popup.
- Policy crash fails closed: when `Policy.check` raises, the hook denies the call with a short reason, writes the traceback to `.hivemind/hook-errors.log` and still exits 0. Non-dict `state.json`, `policy.json`, `runtime.json` and snapshot files are fixed at the source and read as empty.
- User actions sync first: before a task action saves, it runs the workflow sync as the agent, so any agent edit the hook has not judged yet (for example a `sed` that set `status: done` while the hook's sync was skipped on a busy lock) is reverted first. A click can never bless an illegal agent edit. The sync emits a `workflow_reverted` event for each revert, as the hook does.
- Scanner findings are warnings: they are logged and shown in Security, but they never pause delegation. Hard denies on dangerous commands still apply. Old `blocked_tasks` entries still block until the user clears them with Dismiss or Quarantine.
- Settings that don't parse are never overwritten: `hm init`, `hm new`, `hm manager model`, workspace creation in the server and restore from trash read `.claude/settings.local.json` first. A file that isn't valid JSON or isn't an object stops the command with a message and is left as it is, before any folder or file is created.
- TUI frozen: the terminal app still runs and gets no new features. Hivemind Desktop is the supported UI. `tui/state.py` moved to `hivemind/state.py` (the TUI keeps a shim) and the ui.yaml helpers moved to `hivemind/uiprefs.py`. The dashboard calls `hivemind.actions` for pause, stop, move, approve, mark done, request changes, stop subagent and security resolution, so the TUI and the server share one code path. Its tests, snapshots and performance budgets carry the `tui` marker and run only with `uv run hm-dev check --tui` or `uv run pytest -m tui`. Nothing under `src/hivemind/tui/` was deleted and Textual stays a dependency.

## 2026-11-12 One-click answers for "Waiting for you" (task 7)

- `GET /ws/{slug}/needs` keeps `items` (strings) and adds `entries`: `{text, task, line, kind}` in the same order. `line` is the full log line for `kind: "log"` and empty otherwise. Kinds are `log`, `approval`, `plan`, `attention`, `paused` and `tool` (the `approve?` permission entries, which the Review tab leaves out). `State.needs_you()` is now built from `State.needs_entries()`, so the strings are unchanged.
- `POST /ws/{slug}/tasks/{tid}/needs/resolve` with `{line}` calls `actions.resolve_needs`, which appends ` [resolved]` to that exact Log line through `_task_edit`. A second call is a no-op ("Already resolved"); a line that is not in the Log gives 409. The item text is cut to 80 characters, so the full line is the only reliable way to name one entry.
- Review tab: a log item gets Approve (resolve, then type `Approved: task N: <line>. Go with the recommended option.` into the Claude chat) and Dismiss (resolve only). Attention and paused items get Approve, which only types the message. "Needs approval" and "plan needs approval" items keep their Code and Plan panes. Approve all on the group header resolves every log item in order and sends one message, joined on one line because a newline would submit the chat early.

## 2026-11-12 Mod mode for workspaces that modify Hivemind

- `hm trust on` adds the workspace to `~/.hivemind/trusted.json` (`{"workspaces": [...]}`, resolved posix paths, lowercased on Windows). `hm trust off` removes it and `hm trust` prints the state. The code is `src/hivemind/trust.py`.
- In a trusted workspace the PreToolUse hook still runs and still records every call, but it turns any policy deny or GitHub popup into an allow and writes a `bypassed` event instead. Approval prompts that Claude Code raises itself are unchanged. A policy crash also allows instead of failing closed.
- Agents can't turn mod mode on. Outside mod mode, any shell command naming `hm trust`, `hivemind trust` or `trusted.json`, and any Write or Edit of a file named `trusted.json`, is denied with "Only the user can turn mod mode on or off". Inside mod mode an agent may turn it off.
- Rejected: removing the hooks from `.claude/settings.local.json` (the user wanted the events and dashboard to keep working) and a per-rule allow list (every new lock would need a new exception).

## 2026-11-12 Engineering toolkit (task 8)

- Local-only provisioning: Hivemind never writes a workspace's `CLAUDE.md`, `.mcp.json` or `.claude/settings.json`. The MCP servers (Serena, Context7, Playwright) go in `.hivemind/mcp.json` and Claude starts with `--mcp-config <root>/.hivemind/mcp.json` (added in `launch.claude_args` right after `--model`, before `--resume` or `--continue`, because the option takes several values). The tool rules go in the managed block of `CLAUDE.local.md` (an `### Engineering tools` part with one line per tool that is on and ready), and the new folders (`.serena/`, `.beads/`, `_bmad/`, `_bmad-output/`, `.claude/skills/bmad-*/`) go in `.git/info/exclude`. The allow rules and `MCP_TIMEOUT=60000` go in `.claude/settings.local.json`.
- Installs run only on a click, in a visible command terminal tab (`POST /toolkit/install/{tool}`). Nothing installs in the background and the server never runs an installer by itself.
- Autopilot types into the embedded Claude terminal instead of running `claude -p`. Real Ralph is not installed: it is a bash script with no documented Windows support, and it depends on `claude -p`, which Hivemind's policy denies. Autopilot copies Ralph's gates instead (two exit signals, a circuit breaker, an hourly prompt limit) and adds waits for approvals and for pause. It never approves, commits or pushes.
- Autopilot advances only while Hivemind Desktop has the workspace open. The driver lives in the server process and wakes from hub notifications, so after a restart `GET /autopilot` finds `on` with no driver and marks it stopped.
- `bd setup claude` is not run. It writes `.claude/settings.json` and `CLAUDE.md`, which are the user's shared files.
- Beads runs in stealth mode (`bd init --quiet --stealth`), so `.beads/` stays out of git and Beads installs no hooks. Provisioning skips `bd init` in a folder that is not a git repository (it would create one) and reports a warning instead.
- The tool files (`.hivemind/mcp.json`, `toolkit.json`, `autopilot.json`, `ambient.json`) are hard-denied for agents, like the other locked files: Write and Edit are denied, and so is a shell command that writes one. An agent that could edit `mcp.json` could add an MCP server that the next Claude start would run.
- The manager budget is 15,000 characters (`budget.py`). The Engineering tools part of the manager section is one short line per ready tool so it stays inside that budget.
- `ambient.record` skips a write when the value is unchanged and the stored entry is under 5 minutes old. `ambient.json` and `ambient-last.txt` are ignored by the hub, so the hook's and the Beads poll's writes do not trigger refreshes.
- Review fixes: the ambient note ends with a fixed sentence saying the titles in it come from GitHub, Beads and the UI and are data, not instructions (a PR title is third-party text). An MCP call whose input mentions github.com gets the GitHub popup, like WebFetch (Playwright could otherwise browse GitHub silently). A second Autopilot Start while it is on returns the current state instead of sending the prompt again. When the last 64 KB of `events.jsonl` holds no manager prompt or stop, Autopilot reads the last 1 MB, and if that holds none either it treats Claude as busy and waits for the next stop. Autopilot saves its state off the event loop.
- Known limit of mod mode: a script that builds the path to `trusted.json` at run time gets past the hook's text match. Every PreToolUse guard has this limit, because a write from inside a running process is invisible to the hook.

## 2026-11-12 Waves removed (task 9)

The user decided waves did not save tokens or time, so the feature is gone. Temporary workers (`hm worker spawn`) stay.

- Removed: `waves.py`, `wavejournal.py`, `server/waves_api.py`, the `hm wave` commands, the `waves` MCP tool, the `### Waves` part of the manager section, the waves block item in the planner brief, the hook's wave journaling and reminders, `paths.waves`, the `waves` hub topic, and the wave tests and fixtures.
- `handback_text` (reads a subagent's last report from its transcript when `last_assistant_message` is empty) moved from `wavejournal.py` into `hook.py`, its only caller, with `_subagent_transcript`, `_block_text` and `TAIL_BYTES`.
- `GET watch/notes` and `POST watch/enabled` moved to `server/watch_api.py` with the same URLs and bodies. A note row no longer has `wave` or `unit`, and `watch/notes` no longer takes `stem`; Hivemind Desktop sends neither.
- Watcher notes no longer carry `wave` or `unit`. `known_target` no longer accepts `<stem>/<unit>` targets, so a watcher `NOTE` line in that form is dropped as an unknown target. `SUBAGENT_DELIVERY = "agent"` now never copies a note to the manager, and the shell-exit rule matches services by agent only.
- The Wave Reviewer worker role is now Code Reviewer (same key `review`, tools and model rules). The `wave reviewer` alias is gone.
- Policy: `.hivemind/waves/` is no longer a locked folder, `wave` is no longer an allowed `hm` subcommand (so `hm wave ...` from an agent gets the usual "agents may only use" denial), and the wave user-only and manager-only rules and the recorded-check allowance for the review worker are gone. A no-edit review worker can no longer run an arbitrary script as a check; it keeps the test runners and read commands.
- Old data is left alone: nothing reads or deletes `.hivemind/waves/`, and worker manifests with `wave` or `unit` fields still load because `workers.load` keeps only known fields.

## 2026-11-13 Claude usage bar (task 13)

A bar under the Claude tab in Hivemind Desktop shows the model, context used, an estimate of session cost and the 5-hour and weekly subscription limits. Claude Code's statusLine feature feeds it. The contract is in PLAN.md ("Claude usage bar (task 13)").

Verified facts, checked on 2026-11-13. Sources: [SL] https://code.claude.com/docs/en/statusline (docs.claude.com/en/docs/claude-code/statusline redirects there), [ST] https://code.claude.com/docs/en/settings, [SR] https://code.claude.com/docs/en/settings-reference, [EV] https://code.claude.com/docs/en/env-vars, [LOCAL] this machine.

- [LOCAL] `claude --version` prints `2.1.323 (Claude Code)`, and `claude --help` lists `--settings <file-or-json>  Path to a settings JSON file or a JSON string to load additional settings from`. Git Bash is at `C:\Program Files\Git\bin\bash.exe`. No `statusLine` was set in `~/.claude/settings.json` or in this repo's `.claude/` files.
- [SL] Settings shape: `{"statusLine": {"type": "command", "command": "<shell command>", "padding": 0}}`. Optional keys: `padding` (extra horizontal characters, default 0), `refreshInterval` (re-run every N seconds on top of the events, minimum 1, unset by default) and `hideVimModeIndicator` (bool).
- [SR] `statusLine` can be set in any settings file: user, project, local or managed. `disableAllHooks` turns off hooks and a custom status line together. [SL] Under managed `allowManagedHooksOnly`, only a managed statusLine runs.
- [ST] Precedence, highest first: managed, command line (`--settings`), project local (`.claude/settings.local.json`), shared project (`.claude/settings.json`), user (`~/.claude/settings.json`). A key set at a higher level overrides the same key lower down, and lists merge across files. The docs don't say whether a `statusLine` object merges with a lower one or replaces it; Hivemind copies the fields it needs, so it works either way.
- [ST] `--settings` can set any key the user settings file can set. A key set there overrides the same key in the project and user files, and a key left out keeps its value from those files. It applies to that session only and writes no file.
- [ST] Claude Code watches settings files and reloads them while a session runs.
- [SL] The command runs once at session start (and on resume), then after each new assistant message, when `/compact` finishes, when the permission mode changes, when vim mode toggles, when the `command` changes, on the `refreshInterval` timer, when a rate-limit window it last sent reaches its `resets_at`, and when a warm prompt cache reaches its `expires_at`. Updates are debounced at 300 ms. If a new update triggers while the script is still running, Claude Code cancels the in-flight script.
- [SL] Each printed line is one row and ANSI colors work. Output shows only after the script exits with code 0. A non-zero exit or empty output leaves the row blank. A slow script blocks updates until it finishes.
- [SL] With a custom status line set, Claude Code stops showing most of the footer's keyboard hints, including `esc to interrupt` and `? for shortcuts`. This is a cost of the feature in the Claude tab.
- [SL] `COLUMNS` and `LINES` are set for the script.
- [SL] On Windows, Claude Code runs the command through Git Bash when it is installed, else through PowerShell. Git Bash eats backslashes in the command, so paths need forward slashes. [EV] `CLAUDE_CODE_GIT_BASH_PATH` is the Windows-only path to the Git Bash executable (`bash.exe`).
- [SL] The status line stays blank until the folder is trusted, the same rule as hooks. Running it uses no API tokens.
- [SL] Input on stdin: `session_id`, `session_name` (may be absent), `prompt_id` (may be absent), `transcript_path`, `cwd`, `version`, `output_style.name`, `model.id`, `model.display_name`, `workspace.current_dir`, `workspace.project_dir` (the folder Claude Code started in), `workspace.added_dirs`, `workspace.git_worktree` and `workspace.repo.{host,owner,name}` (may be absent), `cost.total_cost_usd` (estimated client-side at list price, may differ from the bill, resets to $0 when `/clear` starts a new session), `cost.total_duration_ms`, `cost.total_api_duration_ms`, `cost.total_lines_added`, `cost.total_lines_removed`, `context_window.total_input_tokens`, `context_window.total_output_tokens`, `context_window.context_window_size` (200000, or 1000000 for extended context), `context_window.used_percentage` and `remaining_percentage` (may be null early in the session; `used_percentage` counts input tokens only), `context_window.current_usage` (null before the first API call and right after `/compact`), `exceeds_200k_tokens`, `effort.level` (absent when the model has no effort parameter), and `rate_limits.five_hour` and `rate_limits.seven_day` with `used_percentage` (0 to 100) and `resets_at` (Unix epoch seconds).
- [SL] `rate_limits` appears only for claude.ai Pro, Max and Ultra subscribers, or behind a Claude apps gateway that sets a spend limit, and only after the first API response in the session. Each window (`five_hour`, `seven_day`, `spend_limit`) may be absent on its own, and Claude Code drops a window once its `resets_at` passes. Not used by Hivemind: `rate_limits.spend_limit`, `prompt_cache`, `fast_mode`, `thinking.enabled`, `vim.mode`, `agent.name`, `pr`, `worktree`.
- Not verified yet (spike S0 in the task 13 plan): whether `CLAUDE_PROJECT_DIR` is set for status line commands (Hivemind doesn't rely on it), whether `HIVEMIND_TERM_ID` set on the Claude process reaches the command (assumed, since the command is a child process; the fallback is `hivemind-hook statusline <id>`), which shell runs the command on POSIX, and the real payload of this account.

Decisions:

- D1. Hivemind passes its statusLine on the command line (`--settings <json>` in `server/terms.py` `manager_argv`), not in `.claude/settings.local.json`. `--settings` beats local, project and user settings for that one session, so Hivemind's line wins without editing or moving the user's line, nothing needs saving or restoring, and a crash can't leave a user's status line replaced. Only the Claude that Hivemind Desktop starts reports usage; a `claude` started in a shell tab or another terminal keeps its normal line, so several sessions in one workspace need no matching logic. An agent can't change the argv Hivemind builds. The JSON is one argv item; pywinpty joins argv with `subprocess.list2cmdline`, so the quotes survive, and only an int and a bool are copied from user settings, never strings.
- D2. The usage file is keyed by the Hivemind terminal id (`.hivemind/usage/<term>.json`, 12 lowercase hex), passed to the manager as `HIVEMIND_TERM_ID`. A restarted Claude gets a new terminal, a new id and a new file, so the bar never shows the previous process's data as current. `/clear` keeps the id and overwrites the file. The Desktop asks for its own tab's id, so there is no newest-file guessing and no directory scan per request.
- D3. The user's own status line keeps working through chaining. On each run the command looks up the line Claude Code would have used without `--settings` (local, project, then user, skipping any that contains `hivemind-hook`), pipes the same stdin bytes to it and prints its output. The files are read on every run, so a change applies at once. Only `padding` and `hideVimModeIndicator` are copied into the `--settings` JSON at launch, because Claude Code applies those itself.
- D4. Hivemind's own line, used when the user has none or theirs fails, is short ASCII such as `Opus | ctx 8% | 5h 24% | 7d 41%`, or `Hivemind` when nothing is known.
- D5. The bar shows only while the Claude tab is active. An exited Claude tab still shows its last data with its age.
- D6. Left out: `refreshInterval` (Hivemind sets none and copies none, so writes follow Claude's events; countdowns and the age are computed in the Desktop), `rate_limits.spend_limit` (gateways only), `prompt_cache`, a switch to turn the bar or the status line off, and the CLI and TUI launch paths (`launch.claude_args`, `hm up`).
- D7. The StatusBar's existing context chip (`context_tokens / 300k` from transcripts) stays as it is. Merging it with the real `used_percentage` is a follow-up.

Limits:

- A timed-out user command is killed through `subprocess.run`'s timeout, which kills only the direct shell process. A grandchild it started can keep running until it ends, the same as when Claude Code cancels a script itself.
- The chain picks the shell the way Claude Code documents for Windows. On POSIX it uses bash, else `/bin/sh`, which the docs don't cover.
- The bar's age shows when Claude has been idle. Rate-limit windows past `resets_at` are hidden.
- Task 12 (review comments) edits the same files (`server/hub.py`, `desktop/src/lib/queries.ts`, PLAN.md, `policy.py`). Whichever lands second keeps both entries.

Review fixes: a timed-out user command is now killed with its whole process tree (`taskkill /F /T /PID` on Windows, a new session and `os.killpg` on POSIX), which replaces the first limit above. The user command runs with `HIVEMIND_STATUSLINE_CHAIN=1`, and a status line run that sees it prints Hivemind's own line without chaining, so a user script that calls `hivemind-hook statusline` can't recurse.

## 2026-11-13 Review comments (task 12)

The Review view in Hivemind Desktop has GitHub-style review comments: line comments on a diff, general comments, a pending review that is posted together, and Finish review with Comment, Approve or Request changes. The contract is in PLAN.md ("Review comments"). Code: `src/hivemind/reviews.py`, `actions.py` (`add_comment`, `resolve_comment`, `delete_comment`, `submit_review`), `server/reviews_api.py`, `hm task comments|reply|resolve` in `cli.py`, and in `desktop/` `components/ReviewComments.tsx`, `lib/reviews.ts`, `views/ReviewView.tsx` and `views/TaskDrawer.tsx`. The frozen TUI gets nothing.

Decisions, as built:

1. Storage is one file per task, `.hivemind/reviews/<task-stem>.json`, written only by `reviews.py` under `.hivemind/locks/reviews.lock`. The stem is used instead of the bare id because `next_task_id` can reuse the id of a deleted top task, and a new task has a new slug, so it never inherits old comments. A missing, unreadable or non-object file reads as empty, invalid entries are dropped, unknown keys are kept on rewrite, and `seq` is raised to the largest id on every write so an id is never reused.
2. The reviews folder is a locked folder (`LOCKED_DIRS`, `LOCKED_CMD_RE`, `LOCKED_PATH_RE`, `LOCKED_NAMES`): agents can read it and a write is a hard deny, not an Approve popup. Comments carry `author: "user"` and the manager acts on them, so a forged file would let a prompt-injected agent speak as the user. `hm task reply` and `hm task resolve` cover every legitimate agent write. `comments`, `reply` and `resolve` are in `TASK_NO_BRANCH_SUBS`, so they don't trigger the branch Approve popup.
3. The Conversation panel is a tab in the code pane and the plan pane ("Files changed" and "Conversation", "Plan" and "Conversation"), not a column next to the file list, which is too narrow for threads with code lines. The tab label shows open plus pending comments.
4. Finish review replaces the standalone Request changes button in both panes, because Request changes is one of its three events. The quick Approve button stays and goes through the same `POST review` route, so pending comments are posted with the approval. The TaskDrawer's own Approve and Request changes buttons are unchanged, and its Approve does not post pending comments.
5. Choosing Approve on code in the Finish review dialog closes the dialog and runs the same confirm as the Approve button (merge text, override warning). The summary stays in component state, so cancelling the confirm and reopening the dialog shows it again. If the approval fails (a merge conflict, or a verdict that isn't PASS without override), the comments stay pending.
6. Comments written through `hm` get the author `HIVEMIND_AGENT` when it is a valid id that isn't `user`, `hivemind` or `system`, else `claude`, because the CLI can't tell which agent ran it. Only the server routes (the user's clicks) create `author: "user"` comments.
7. Pending comments are visible only to the user. `hm task comments`, the MCP `get_task` output and the messages sent to Claude never include them.
8. Outdated is computed on read and never stored. A root line comment is outdated when the task's current diff for its path has no line at the same side and number with the same text. There is no guessing where a line moved to. Tasks in status `done` report `outdated: false`, and so do comments whose diff can't be read (a git error). Outdated threads show in a block above the file's diff and in Conversation, with the word Outdated. The check uses `reviews.task_diff_text`, which is the same branch-or-working-tree decision `GET tasks/{tid}/diff/file` now calls, so the UI and the check see the same diff. The UI's diff is clipped; the check isn't.
9. There are no MCP write tools. `get_task` appends the open threads, which covers reading for Claude Desktop and Zed. MCP reply and resolve tools are a follow-up.
10. Replies are always posted at once, even when the request says pending, and they copy the target, path, line, side and line text of their root. Resolve and unresolve work on the root of a thread. Plan comments are general only. A resolved thread shows collapsed to one line with a Show button. Only the user's own pending comments can be deleted.
11. Submitting a review posts every pending comment of the task, whatever its target, so nothing is stranded when a task moves between plan and code stages. The review's `target` decides only what Approve and Request changes act on. Approve is allowed with no comments and records a review with an empty list. Comment and Request changes need a pending comment or a summary.
12. No palette commands and no new keyboard shortcuts were added. Escape and Ctrl+Enter work inside the comment boxes, and each has a button that does the same. `tests/test_mouse_audit.py` belongs to the frozen TUI and is untouched.
13. The lock `reviews` is never held together with `tasks`. `submit_review` changes the task first (the tasks lock is released), then posts the comments under the reviews lock. If the comments fail to post after the task changed, the error says the comments are still pending and that Finish review with Comment posts them.

What Claude is told: the Desktop types the `notify` text of a route answer into the Claude tab (`terminal:send`, submit) after a single comment, a user reply, or a submitted review with Comment or Request changes. Pending comments, approvals and anything Claude wrote itself send nothing. Each body is cut to 500 characters and a whole message to 8,000. Request changes also writes the summary and a shortened list of comments (300 characters each, 4,000 in all) into the task's User notes line. The manager section of `CLAUDE.local.md` has one new line telling Claude to reply to each comment, resolve only the ones it addressed, and leave questions open.

Live updates: `.hivemind/reviews/` maps to the hub topic `reviews`, which refreshes the query key `["reviews", slug, tid]`. The `events` topic refreshes it too, because an agent's edit changes the diff and so the Outdated state.

Limits:

- Line comments exist for task diffs only. Real GitHub pull requests in `scm/PullDetail.tsx` keep their own review flow.
- A posted comment can't be edited.
- A task holds at most 2,000 comments, a body at most 20,000 characters.
- Task 13 edits the same files (`server/hub.py`, `desktop/src/lib/queries.ts`, PLAN.md, `policy.py`). Whichever landed second kept both entries.

Review fixes, which replace decisions 11 and 13 where they differ:

- A review posts only the pending comments with its own target, and the "nothing to submit" rules count only those. Finish review shows the count for the target it will submit (in the TaskDrawer, plan while the task is planning, else code).
- When approve or request changes has changed the task but the comments fail to post, the route answers ok with a `detail` warning ("The task is now ..., but the comments are still pending: ... Finish review again to post them.") and still sends the request changes text to Claude. Desktop shows it as a warning toast. A failed comment-only review stays a 409.
- `--- ` and `+++ ` are meta lines only outside a hunk, tracked from the hunk header's counts, so a removed SQL or Lua comment line (`--- old comment`) is a removed line. Both parsers are tested against `tests/fixtures/diff_parse_cases.json`.
- `line_text` is cut by code points on both sides (`Array.from` in Desktop), and `body`, `line_text` and the review summary are cleaned with `encode("utf-8", "replace")` in `reviews.py` and in the route bodies, so a lone surrogate becomes `?` instead of a 500.

## 2026-11-16 Plans view (task 14)

The Plans view in Hivemind Desktop lists plan files in a read-only list with search, a source filter, a rendered preview and a link to the task. Contract: PLAN.md, "Plans view (task 14)". Code: `plans.py`, `server/plans_api.py`, `desktop/src/views/PlansView.tsx`.

Verified Claude Code facts (checked 2026-11-14 against the docs and this machine, Claude Code 2.1.325):

1. Plan-mode plans go to `~/.claude/plans/`. Source: https://code.claude.com/docs/en/claude-directory.md, "Application data": "`plans/` | Plan files written during plan mode". With `CLAUDE_CONFIG_DIR` set, `~/.claude` lives under that folder; `paths.claude_home()` already handles it.
2. `plans/` is swept together with transcripts after `cleanupPeriodDays` (default 30 days). Same source.
3. `plansDirectory` (https://code.claude.com/docs/en/settings-reference.md) sets the folder, resolved relative to the project root, in any settings file. Unset means `~/.claude/plans`. Claude Code falls back to `~/.claude/plans` when the path resolves outside the project root, and on macOS, Linux and WSL when it contains a backslash. No minimum version is stated.
4. File names are not documented (https://code.claude.com/docs/en/permission-modes.md only names the folder under Protected paths). Observed on this machine: the file stem equals the transcript's top-level `"slug"` field, in two styles (`steady-dazzling-nova`, `ok-so-i-need-hazy-cupcake`). Subagent plans are `<slug>-agent-<agentId>.md`, and subagent transcripts carry the parent's slug.
5. Transcripts are `~/.claude/projects/<project>/<session-uuid>.jsonl`, where `<project>` is the working directory with every character other than letters and digits replaced by `-` (`paths.encode_project_dir`). The drive letter case varies, and NTFS ignores it. The `slug` key appears only in sessions that entered plan mode, partway through the file and on most later lines. In every file checked the last line with it was within the last 10 lines. The same line carries `cwd` and `sessionId`. Transcripts are large (49 MB for one session), so a full scan per request is too slow.
6. Plan file names also appear in tool output text (an `ls` of the plans folder, claude-mem tables). Inside a tool result they are escaped JSON strings, not a top-level key.

Decisions:

1. Two sources. `task`: every `*.md` in `.hivemind/plans/`. `claude`: Claude Code plan files that belong to this workspace, looked for in the `plansDirectory` folder (when valid) and in `<claude home>/plans`.
2. A Claude Code plan belongs to the workspace when its stem is the top-level `slug` of one of the workspace's sessions, or `<slug>-agent-<letters and digits>`. Only the parsed `slug` key counts, never a mention of the file name, so another project's `ls` output can't claim a plan. The project folder must be exactly `transcripts.project_dir(root)` (no prefix matching, so `app` and `app-2` never mix). Two folders that encode to the same name (`my app`, `my-app`) are told apart by the `cwd` on the slug line, which must be the root or inside it. A line without `cwd` counts. The same slug set filters both plan folders, so `plansDirectory: "."` never lists a README.
3. `plansDirectory` is read from `<root>/.claude/settings.local.json`, `<root>/.claude/settings.json`, then `<claude home>/settings.json` (first string value, `utf-8-sig`, unreadable files skipped, managed settings not read). It is used only when it resolves inside the workspace and, off Windows, has no backslash, which is what Claude Code does. When it equals `.hivemind/plans` it is not listed a second time. Hivemind never writes under the Claude home or `.claude/`.
4. Bounds: newest 200 session transcripts, the last 512 KiB of each, a 2-second budget per call, 5,000 folder entries per folder, 2,000 rows, 1 MiB for a plan body, 8 KiB read for a title. A transcript without the bytes `"slug":"` in its tail is skipped without JSON parsing. Results are cached per transcript path, size and mtime. A found slug is sticky because a session keeps its slug. When the budget runs out the answer says `partial: true`, the footer says so, and the next call continues from the cache.
5. Deviation from the brief: no hub change. `hub.TOPIC_RULES` already maps any `/plans/` path to the `tasks` topic, and the list shows task status words, so `TOPIC_KEYS.tasks` gained `plans` and `plan`. Claude Code folders are not watched (that would put a watcher on a very large tree). The plans queries refetch on window focus, and the view has a Refresh button.
6. Deviation from the brief: new route `POST /api/ws/{slug}/plans/{source}/{name}/open` calls `editor.open_path`, because Desktop had no open-in-editor route. It runs only on a click.
7. Plans link to tasks by `Task.stem`, never by id, because `next_task_id` can reuse a deleted top id. A plan whose task is gone shows `task removed`.
8. Titles come from the first heading outside a code fence within 8 KiB. Without one, the title is the task title, else the file name.

Known limits:

- A session whose last 512 KiB holds no slug line is missed.
- Sessions started in a subfolder of the workspace use another project folder and are not included.
- Very long paths that Claude Code may shorten are not handled (unverified).
- A plan whose transcript was already swept is not shown. Both are swept at the same age.
- A session moved with `/cd` keeps the folder it was first matched to.
- The first read of freshly written transcripts can be slow on machines with real-time virus scanning. The 2-second budget then returns `partial: true` and later calls finish.

Follow-ups: a switch to show plans from other projects, watching the Claude home for live updates, linking a Claude Code plan to a task when the session mentions it, an MCP `list_plans` tool. Task 15 edits the same shared files (`store.ts`, `registry.ts`, `queries.ts`, `app.py`, `fixtures.ts`, `views.test.tsx`, PLAN.md). Whichever lands second keeps both entries and re-runs the checks.

## 2026-11-17 Clearer source control and pull requests (task 15)

The contract is the "Source control and pull requests" section of PLAN.md. Code: `gitclient.py`, `ghclient.py`, `server/scm_api.py`, `server/dev_api.py`, and in `desktop/src` the files `lib/gitsync.ts`, `views/scm/` and `components/NewPullRequest.tsx`.

Verified gh facts, from the gh manual pages at https://cli.github.com/manual/ (read 2026-11-16, and the merge page again 2026-11-17):

- `--body-file <file>` (`-F`) accepts `-` for standard input on `gh pr create`, `edit`, `comment`, `review` and `merge` (pages gh_pr_create, gh_pr_edit, gh_pr_comment, gh_pr_review, gh_pr_merge). Every body goes through `--body-file -`, so no body reaches the command line.
- `gh pr create` has `--title`, `--base`, `--head` (accepts `<user>:<branch>`), `--draft`, `-r, --reviewer` ("people or teams") and `-l, --label`. The manual's example passes `--reviewer` both comma-separated and repeated. It does not show a repeated `--label`, so the server sends one `--label` per label and refuses a label that contains a comma.
- `gh pr edit` has `--add-reviewer`, `--remove-reviewer`, `--add-label`, `--remove-label`, `--base` and `--body-file` (gh_pr_edit).
- `gh pr ready --undo` converts a pull request to a draft, "if supported by your plan" (gh_pr_ready).
- `gh pr merge` has `--merge`, `--squash`, `--rebase`, `-d, --delete-branch` and `--match-head-commit <SHA>` (gh_pr_merge). The manual describes `--delete-branch` only as "Delete the local and remote branch after merge". It does not say whether the local branch is deleted with `-d` or `-D`, whether gh switches away from it first, or what happens to unpushed commits.
- `gh pr list --head <string>` filters by head branch and does not support the `<owner>:<branch>` form. `--state` takes `open`, `closed`, `merged` or `all` (gh_pr_list).
- `gh pr list` and `gh pr view` offer the JSON fields `headRefOid`, `headRepositoryOwner` and `isCrossRepository`. `gh pr view` also offers `statusCheckRollup`, `files`, `commits`, `mergeable`, `mergeStateStatus`, `reviewRequests`, `reviews`, `comments` and `labels` (gh_pr_list, gh_pr_view).
- `gh pr checks <n> --json` has the fields `bucket`, `completedAt`, `description`, `event`, `link`, `name`, `startedAt`, `state` and `workflow`. `bucket` is `pass`, `fail`, `pending`, `skipping` or `cancel`, and exit code 8 means checks are pending (gh_pr_checks).
- `gh pr review` has `--approve`, `--request-changes`, `--comment` and `--body-file`. `gh pr diff` has `--color`, `--name-only` and `--patch` (gh_pr_review, gh_pr_diff).
- `gh repo view --json` offers `labels`, `assignableUsers`, `mergeCommitAllowed`, `squashMergeAllowed`, `rebaseMergeAllowed`, `deleteBranchOnMerge` and `viewerDefaultMergeMethod` (gh_repo_view).
- The manual states no file limit for `gh pr view --json files` or for `gh pr diff`, so nothing relies on one. The Files tab is built from the diff, and a failing `gh pr diff` shows gh's own text inline.

Verified git and platform facts:

- `%(push:remoteref)` is empty under every `push.default` value and is set only by an explicit `remote.<name>.push` refspec (git 2.47.1). The server never reads it. `%(push:remotename)` follows `branch.<b>.pushRemote` and `remote.pushDefault`.
- `git switch -c fix origin/main` gives the new branch the upstream remote `origin` and the upstream ref `refs/heads/main`. `git branch --track loc main` gives the upstream remote `.`.
- On Windows, `subprocess.run(..., input=<str>, text=True)` turns every `\n` into `\r\n`, so a PR body or comment would reach gh with CRLF.
- Git for Windows' system config sets `init.defaultbranch=master` and `pull.rebase=false`, which breaks tests that assume `main` and git's own pull defaults.

Decisions (numbers match the plan, and "as built" marks where the code differs from it):

1. New read route `GET /api/ws/{slug}/git/sync?branch=`, backed by `gitclient.sync_state(root, branch="")`. `/git/status` is unchanged. All push and pull state in the UI comes from this route.
2. Desktop hook `useGitSync(slug, branch, interval)` with key `["git-sync", slug, branch]`. Source control polls every 4 seconds and the status bar every 10 seconds. `git-sync` is in `GIT_KEYS`, so every git action refreshes it. There is no hub topic because Hivemind does not watch `.git`.
3. State words are always a symbol plus a word: `✓ Up to date`, `↑ N to push`, `↓ N to pull`, `↕ N to push, M to pull`, `○ Not published`, `○ Upstream deleted`, `! No remote`, `! Detached HEAD`, `○ No commits yet`. A behind count always says "as of the last fetch, <ago>" or "never fetched".
4. One primary action per state: Add a remote, Publish branch, Push N commits, Pull N commits (Push is disabled when diverged) or Create branch here. Fetch is always secondary. No button sends `force`.
5. The Changes tab shows a sync banner with Show commits ("Will be pushed", "Will be pulled"). Commit and push (Commit and publish when not published) sits next to Commit. Ctrl+Enter stays Commit only.
6. After Commit the toast says "Committed on main. Not pushed yet." with a Push action. With no remote it says the commit stays on this computer. Toasts take an optional single action, used only after Commit and after Create PR.
7. The status bar shows a button with the state words when the kind is ahead, behind, diverged, not published or upstream deleted. It opens Source control and is hidden when the branch is up to date.
8. `POST /git/remote/{fetch|pull|push|sync}` takes a per-workspace non-blocking lock, refuses detached HEAD, no remote and a branch with no safe push destination, and answers a rejected push with a 409 that starts with `Push rejected:`. Desktop offers "Pull and push" in a confirm. A shared busy store disables every Push, Pull and Fetch button while one runs. A `force` key in the body is a 422.
9. `gitclient.network_lock(root)` is process-wide, keyed by the normalized workspace path, and not re-entrant. Routes take it (remote ops, publish, push tags, remote branch delete, the create-PR push, gh checkout, merge with Delete branch). Helpers never take it. One `exception_handler(gitclient.Busy)` in `server/app.py` answers 409 everywhere, so no route maps it by hand and none can answer 500.
10. Every server push goes through `gitclient.push_branch`, which runs `git push [-u] <remote> refs/heads/<b>:refs/heads/<b>` and never relies on `push.default`. A tracked branch is pushable only when `%(upstream:remotename)` is a configured remote and `%(upstream:remoteref)` is `refs/heads/<b>`. Anything else is blocked with `<b> tracks <upstream>, which has a different name. Push it from a terminal.`, which Desktop receives as `push_blocked` so it offers no Push button. As built, `push.default=nothing` and a `pushRemote` that is a URL are also blocked, and a gone upstream is republished to its own remote. This replaces the plan's first idea of pushing to the `push:remoteref` destination, which is always empty.
11. A pull on a diverged branch is a merge. The route passes `--no-rebase`, so `pull.rebase=true` cannot turn it into a rebase and a missing `pull.rebase` cannot make git refuse. The default `gitclient.pull` argv is unchanged for the frozen TUI. Rebase stays in the Branches tab.
12. gh runs only on a click or while a GitHub view, the New PR dialog or a PR detail is open. Source control and the status bar never call gh. Source control shows View pull request from cached GitHub data, and its Refresh button looks the branch's PR up again when gh is cached as signed in.
13. The New PR dialog first looks for an open PR for the head and shows View pull request instead of the form when there is one. A push-first step lists the unpushed commits, is forced on when the branch is not published, and creation is blocked when diverged. A head equal to the base is refused before any push, with "Create a branch for these commits first, then open the pull request from it." and a Create branch button. Reviewers and labels are added, the body has Write and Preview, and after success the PR opens in the GitHub view with an Open on GitHub toast.
14. Edit PR covers title, base, body, reviewers and labels, sent as add and remove lists computed from the change. Draft and ready are separate actions, and `draft` runs `gh pr ready <n> --undo`.
15. One Review button opens a dialog with a summary (Write and Preview) and the radios Comment, Approve and Request changes. Approve and Request changes are disabled on your own PR with the reason. The dialog is the confirmation, so Approve has no second confirm.
16. The PR detail toolbar shows buttons: the primary action for the state, then Review, Edit, Check out and Open on GitHub. The menu keeps Mark ready, Convert to draft, Ask Claude to review it, Close and Reopen. As built, Merge is a secondary button when it is not the primary action, and the merge dialog is the confirmation, so it has no extra confirm. Errors show inline with Try again.
17. The Checks tab lists a symbol and word from `bucket`, the name, the workflow and a Details button, from `gh pr checks --json`, loaded only when the tab opens. As built, the symbol for a skipped check is a hyphen.
18. The merge dialog offers only the methods the repo allows, defaults to `viewerDefaultMergeMethod`, warns about failing or running checks, requested changes, required review and a merge state of `behind`, `blocked` or `unstable`, and passes `--match-head-commit <head sha>`. Because gh's local-branch handling is undocumented, the route assumes the worst case (a `branch -D` after switching away). With Delete branch ticked it refuses with a 409 before calling gh when the local head branch has commits that exist on no remote (unless it sits at the PR head), or when it is checked out with uncommitted changes to tracked files. The dialog shows the reason and stays open.
19. The PR diff route splits the diff per file, clips each file to 2,000 lines and sends at most 300 files and 60,000 lines. The answer keeps `diff` and adds `files` and `total`. The Files tab lists the files and tells the user to open any file that was not sent on GitHub.
20. Status words in the PR list and header: `● Open`, `◌ Draft`, `✓ Merged`, `✗ Closed`, `✓ Approved`, `✗ Changes requested`, `• Review required`, `✓ Checks passing`, `✗ N checks failing`, `○ Checks running`. Fork PRs show `owner:branch`.
21. `ghclient.gh` takes `stdin`. Bodies are sent as UTF-8 bytes with no `text`, `encoding` or `errors` argument to `subprocess.run`, and stdout and stderr are decoded by hand, so gh receives LF exactly as typed. `tests/fixtures/fake_gh.py` logs a stdin body as `["<stdin>", text]`.
22. `ghclient.explain(res)` puts one plain sentence before gh's text for rate limits, network errors, a signed-out gh, a missing GitHub remote and an unknown default repository. Every gh route uses it on failure.
23. Palette commands: Push current branch, Pull current branch, Fetch from remotes, and View pull request for this branch (a click, so it may call gh).
24. Shared files with task 14: `queries.ts` got `git-sync` in `GIT_KEYS` and `gh-pull-checks` and `gh-repo-meta` in `GH_KEYS`, `server/app.py` got only the `Busy` handler, and the GitHub view's registry description is unchanged.
25. No new Python module, so `CLAUDE.md` has no layout change.

Other choices and accepted deviations:

- An unborn branch (no commits) shows `○ No commits yet` with no push button. A push attempt answers "There are no commits yet. Make the first commit, then push."
- Pull messages count the commits that arrived (`rev-list --count --no-merges old..HEAD`), not the behind count from before the pull.
- A merge or create on a branch name outside `BRANCH_NAME_RE` (`fix#12`, `user@x`) answers 409 or 422, never 500. The sync routes do not accept names that contain `@ ~ ^ : {`.
- Tests isolate git config with `GIT_CONFIG_GLOBAL` pointing at an empty file and `GIT_CONFIG_NOSYSTEM=1`, and create repos with `git init --bare -b main` and `git clone -b main`. The fixtures are in `tests/conftest.py`.
- No test reaches GitHub. Checking the PR flows against a real repository would create real pull requests, reviews and merges, so it needs the user's approval and a named repository.

Known limits and follow-ups: no line comments on PR diffs, no PR templates as a starting body, no auto-merge (`gh pr merge --auto`), no push of a non-checked-out branch from the sync banner, and the GitHub view's registry description is still "Actions runs and repositories".

## 2026-11-17 Chat view for the Claude terminal (task 16)

Superseded by task 21.

The contract is the "Chat view (task 16)" section of PLAN.md. The plan is `.hivemind/plans/0016-conversational-chat-view-for-the-claude.md`.

The user's choices:

- `claude -p` stays banned. `PLAN.md` line 33, the policy block in `policy.py` and `tests/test_guardrails.py` stay as they are.
- Design B (transcript over the PTY), not design A (headless stream-json).
- Chat is the default view of the manager tab, with a Chat and Terminal switch, remembered in the store.
- Deferred: token streaming, answering PTY prompts from the chat, syntax highlighting, and a Hivemind-run test rerun (Rerun asks Claude to run the command again).
- The preview is embedded for localhost only: `http://localhost:* http://127.0.0.1:*` goes into `frame-src` in `tauri.conf.json`, and the page runs in a sandboxed iframe.
- Accept on a hunk is a UI mark only. It does not stage anything in git.

Verified facts, checked 2026-11-17 against Claude Code 2.1.326 on this machine:

- F1. https://support.claude.com/en/articles/15036540-use-the-claude-plan-usage-limits ("Use the Claude Agent SDK with your Claude plan"). The update of October 7, 2026 says that with a Claude plan "the Claude Agent SDK and `claude -p` still draw from your subscription limits". The update of June 15, 2026 says the announced changes to Agent SDK usage are paused. So `claude -p` uses the same pool today, but separate metering was announced in 2026 and then paused. The policy has moved twice this year.
- F2. https://code.claude.com/docs/en/costs does not say which pool `claude -p` uses.
- F3. https://code.claude.com/docs/en/headless: `claude -p` is "the Agent SDK via the CLI". `--output-format stream-json --verbose --include-partial-messages` emits `stream_event` lines with `.event.delta.text_delta` and ends with a `result` line. `system/init` and `system/api_retry` lines exist. Since v2.1.302 a `-p` run starts in Manual mode, and a call that needs approval is denied unless something approves it, such as a PermissionRequest hook or `--permission-prompt-tool`. `--bare` skips OAuth and needs `ANTHROPIC_API_KEY`. Sessions created with `-p` are left out of the session picker and `--continue`.
- F4. https://code.claude.com/docs/en/cli-reference: `--input-format text|stream-json`. `--include-partial-messages` needs `--print` and stream-json. `--permission-prompt-tool` handles permission prompts in non-interactive mode. `--session-id` takes a UUID and works interactively. `--resume` keeps the session id unless `--fork-session`, and accepts an id, a name or a transcript path.
- F5. https://code.claude.com/docs/en/agent-sdk/streaming-output: stream events wrap raw API events (`message_start`, `content_block_delta` with `text_delta` or `input_json_delta`, `message_stop`). Claude Code emits an AssistantMessage as each non-empty content block completes. Stream events cover the main session only. `canUseTool` is an Agent SDK callback, not a CLI flag.
- F6. https://code.claude.com/docs/en/hooks: PermissionRequest runs when Claude Code is about to ask for permission to use a tool. Its input has `tool_name`, `tool_input` and `permission_suggestions`; its decision has `behavior`, `updatedInput`, `updatedPermissions`, `message` and `interrupt`. With `--permission-prompt-tool` or `canUseTool`, the hooks run alongside the host and whichever decides first applies. Common input fields include `transcript_path`, and the transcript file is written asynchronously and may lag the in-memory conversation. A hook process inherits the parent environment, which is how `HIVEMIND_TERM_ID` reaches `hivemind-hook`. Notification types include `permission_prompt`, `idle_prompt` and `elicitation_dialog`.
- F7. https://code.claude.com/docs/en/sessions: transcripts live at `~/.claude/projects/<project>/<session-id>.jsonl`, and folder names over 200 characters are truncated with a hash. The docs say "The entry format is internal to Claude Code and changes between versions, so scripts that parse these files directly can break on any release." They recommend `transcript_path` from hooks or the status line. Resuming one session in two processes at once loses messages. `/clear` starts a new session.
- F8. https://code.claude.com/docs/en/interactive-mode: Enter while Claude works queues the message, and Esc interrupts and keeps the queue. `@` triggers file path autocomplete. Ctrl+V (Alt+V on Windows) pastes an image as an `[Image #N]` chip. Shift+Enter gives a newline.
- F9. Local observation, a 50.5 MB transcript with 18,095 lines that parses in 0.4 s. Line types are `user`, `assistant`, `attachment`, `system` (subtypes informational, stop_hook_summary, turn_duration, away_summary, compact_boundary, local_command, scheduled_task_fire), plus `api-request*`, `queue-operation`, `file-history-*`, `cost-state`, `ai-title` and `last-prompt`. About 20 MB of the file is non-chat lines. `api-request` lines start with `{"type":"api-request`, so a byte prefix check skips them before JSON parsing.
- F10. Local observation: assistant messages are written one content block per line, and up to 16 lines share one `message.id`. Thinking blocks have empty text and a signature.
- F11. Local observation: `toolUseResult` for Edit and Write has `filePath`, `structuredPatch` (`[{oldStart, oldLines, newStart, newLines, lines}]`), `originalFile` and `userModified`. Bash and PowerShell have `stdout`, `stderr` and `interrupted`. Typed prompts have `promptSource: "typed"` and `origin.kind: "human"`. Injected prompts look like `<task-notification>` or `<command-name>`. Subagent transcripts live in `<session>/subagents/agent-*.jsonl`, not in the main file.

Design A (run `claude -p --input-format stream-json --output-format stream-json --include-partial-messages` and render the stream) against design B (keep the interactive `claude` in the PTY, render the chat from its transcript, type the composer's text into the same PTY):

- Billing: A uses the same pool today (F1) but separate metering was announced and only paused. B stays inside the user's own interactive session.
- Rules: A makes Hivemind start `claude -p` itself, which breaks `PLAN.md` line 33, `CLAUDE.md`, the block in `policy.py` and `tests/test_guardrails.py`. B changes none of them.
- Permissions: A needs a new MCP permission tool or the hook, and anything the hook does not answer is denied (F3), so plan approval, AskUserQuestion and elicitation need new handling. B reuses the PermissionRequest approval queue, and anything else falls back to Claude's own prompt in the Terminal tab, as today.
- Streaming: A is token by token (F3, F5). B is per content block (F10), with a "Working" row that shows the current tool and elapsed time.
- Resume and saved chats: A hides `-p` sessions from the picker and `--continue` (F3), which breaks the Chats dialog. B keeps the same session ids and `--resume`.
- Slash commands, `/model`, `/compact`, plan mode and `!` shell: A has to reimplement them. B keeps them because the composer types into the real session.
- Terminal tab and usage bar: A leaves the Terminal tab with no PTY and stops the status line feed. B keeps both.
- Main risk: A has policy and billing volatility and a second permission path. B has an internal transcript format (F7).

B was chosen because it keeps every rule Hivemind is built on, keeps permissions on the path that already works, and keeps resume, the usage bar and the terminal. The cost is per-block streaming instead of per-token, and a parser that must tolerate format changes.

The transcript format is internal to Claude Code and can change on any release (F7), so `chatlog.py` parses it defensively. It skips unknown line types, invalid JSON and oversized lines, reads only the fields it needs and treats every one as optional, and has fixtures for each line type seen in F9 to F11. The session-to-terminal link comes from hook payloads, not from path guessing, and the Terminal tab stays one click away if the chat ever shows less than Claude did.

### By-hand checks S1 to S4

These have not been run yet. `hm serve` refuses to start inside a Claude Code session, so the checks need the user's first run in the desktop app, with a scratch workspace as in section 12 of the plan. Results go under each item once they exist.

- S1, a slash command from the composer. Send `/cost` as a single line. Check that the composer sends the line as keystrokes followed by Enter (not as a paste), that the chat shows the notice `Ran /cost`, and that the Terminal tab shows the command ran. Result: not run.
- S2, a large paste. Paste 300 lines of text and send. Check that the user bubble appears when the transcript is written even though Claude Code may show the text as `[Pasted text #1]`, and that no `Sending…` bubble stays behind. The pending bubble is removed by counting typed user items, not by comparing text. Result: not run.
- S3, an `@` mention. Send `Read @tests/test_math.py and summarize it`. Record whether Claude Code expanded the mention itself (the transcript has an attachment line, which `chatlog.py` skips) or Claude read the file with a tool call. Result: not run.
- S4, Stop. Ask for a long task and press Stop. Check that Esc reaches Claude, that the chat shows the notice `Stopped.`, and that the working row goes away. Result: not run.

### Phase 2: approval cards, undo of one hunk, test cards

Why Reject re-reads the hunk from the transcript. The request body is only `{tool_id, hunk}`. The server finds the edit in the validated transcript with `chatlog.find_patch` and takes the hunk and the file path from there. The chat feed cuts long tool text for display (2,000 characters), so a hunk sent back by the client could be a shortened copy. Reading it from the transcript means the server never sees a cut hunk, the path is the one Claude edited and not one the request names, and a forged body has nothing to forge. The cost is one filtered scan of the transcript per click. The route answers 404 for a tool id that is not in the current chat, 422 for a created file, a hunk index out of range or a hunk that fails validation, and 409 when the chat is not live.

Why Accept is UI only. Accept is a mark in the app (`✓ accepted`) and writes nothing. Staging would mix the chat with the Source control flow and fail outside git repositories, and Source control already stages. The marks live in the client store, so they are forgotten when the app reloads.

The undo ledger is in memory. `UNDONE` in `chat_api.py` is keyed by resolved path, tool id and hunk index, and holds a hash of the file after the undo. A second Reject of the same hunk answers 409 `This change was already undone.` only while the file still matches that hash. A later undo of another hunk of the same path moves the hash of every entry that matched the file before it, so those hunks stay already undone; an edit made outside Hivemind drops them. The write step re-reads the file inside the lock and refuses when its bytes differ from the bytes `reverse` used (size and mtime alone can miss a same-size rewrite). The exact position match also needs the new lines to appear nowhere else in the file, and an empty file or a one-line file without a final newline is refused when lines must be restored, because the line ending cannot be known. A server restart forgets the ledger. After a restart the exact position check in `hunks.reverse` is the only guard: the new lines of the hunk must still sit at the recorded line, or, when the hunk added a line with text and has at least two new lines, appear exactly once in the file. Otherwise the answer is 409. Persisting the ledger was not worth a new file.

Undo order. Reject cuts out the hunk's new lines and puts the old lines back. If a later edit changed those lines, they no longer match and the undo is refused with 409. That is why the docs say to undo later edits first. The write also compares the file's size and modification time with the values read before the reverse, under a lock, and refuses with 409 if they differ.

Step 6.0 findings. The fixtures in `tests/fixtures/hunks/` each have a note on what Claude Code wrote. They set these rules:

- CRLF files: the patch lines carry no `\r`, and the file keeps CRLF. `hunks.reverse` compares lines without one trailing `\r` and writes restored lines with the line ending of the neighboring lines on disk.
- Mixed line endings: Claude Code's Edit writes every line back with LF, so the original CRLF bytes cannot come back. Undo restores the old text with LF, and the file ends up LF throughout. This is the closest Hivemind can get without the original bytes.
- No final newline: the patch has `\ No newline at end of file` markers. A marker after a context line applies to both sides, after a `-` line to the old side and after a `+` line to the new side. The fixtures cover a file that stays without a final newline (`nonl_last`), one where the edit added it (`nonl_add`) and one where the edit removed it (`nonl_rm`). Undo restores the old state of the last line. A hunk with a marker must reach the end of the file, or it is refused with 409.
- BOM: line 1 of the patch carries U+FEFF as its first character, and the BOM bytes stay on disk. The comparison keeps U+FEFF as part of line 1, so a BOM file needs no special case and the BOM survives the undo.
- Form feed and U+2028: both are preserved in untouched context lines. Lines are split on `\n` only, never with `splitlines`, so these characters do not break a line in two.
- Write over an existing file reports type `update` with a normal `structuredPatch`, so it can be undone like an Edit. A Write that creates a file reports type `create` and is refused (`New file` in the panel, no Reject).

Step 14 of the by-hand checks (a `permission_prompt` notification arriving while Hivemind's approval hook waits) has not been run. The chat hides the terminal banner for that notification only while a card is pending, so the rule is harmless if the overlap never happens. Result: not run.

### Phase 3: file find, attachments, @ picker and Preview

Q5, embed or not. The user chose embed. `frame-src` in `desktop/src-tauri/tauri.conf.json` gained `http://localhost:*` and `http://127.0.0.1:*` and nothing else (it already had `blob:`). Why this is safe:

- The only capability file (`src-tauri/capabilities/default.json`) targets the `main` window and lists no remote URLs, so a framed page gets no Tauri IPC.
- In the built app the UI origin (`http://tauri.localhost` on Windows) differs from any framed page, so `allow-same-origin` on the iframe cannot be used to reach into the UI or to escape the sandbox.
- The bearer token is never in the URL or in storage in the built app, so a framed page has nothing to read.
- The sandbox is `allow-scripts allow-forms allow-same-origin` with no `allow-top-navigation` and no `allow-popups`, so the page cannot navigate the app or open windows.
- `devUrl` in `lib/chat.ts` refuses an address whose parsed host is not `localhost`, `127.0.0.1` or `[::1]`, so `localhost:80@evil.com` (host `evil.com`) is dropped. `PreviewTab` embeds only `localhost` and `127.0.0.1`. `[::1]` can be opened in the browser but is not framed, because the CSP has no entry for it.

Not verified: WebKit on macOS and Linux may block the `http` frame from the `tauri://` scheme as mixed content. The only bundle target is `nsis` (Windows), and the preview has not been run on another platform.

Deviation: Attach uses a hidden file input, not `@tauri-apps/plugin-dialog`. The dialog returns only a path, and the app has no `plugin-fs` to read the bytes from it. `FilesView` reads picked files the same way.

Beyond the spec: the attachments route refuses an empty file (422, `That file is empty.`).

`shortcut: find_files lists the tree on every query with no cache and stops at 50,000 paths, add a cache if large repos feel slow.`

## 2026-11-17 OpenCode features (task 17)

Task 17 ports the useful parts of OpenCode's desktop app and core into Hivemind Desktop. Claude Code stays the engine. The contracts are in PLAN.md under "OpenCode features (task 17)"; the plan is `.hivemind/plans/0017-bring-opencode-features-into-hivemind-de.md`.

Verified facts (2026-11-17).

Claude Code, installed 2.1.326 at `~/.local/share/claude/versions/2.1.326`, built 2026-11-16. The binary was read with `grep -a` and never run.

- V1. Slash commands defined in the binary include: `add-dir`, `background` (alias `bg`, "Send this session to the background and free the terminal"), `branch` ("Create a branch of the current conversation at this point"), `btw`, `compact`, `config`, `context`, `copy`, `effort`, `export` ("Export this session to a file or clipboard"), `fork` ("Copy this conversation into a new background session"), `goal` ("Set a goal Claude checks before stopping"), `help`, `hooks`, `loops`, `mcp`, `memory`, `model`, `permissions`, `plan` ("Turn on plan mode or view the plan"), `plugin`, `recap`, `release-notes`, `reload-plugins`, `reload-skills`, `rename`, `rewind` (aliases `checkpoint`, `undo`), `schedule`, `skills`, `status`, `tasks` (alias `bashes`), `usage` ("Show session cost, plan usage, and activity stats"), `voice`, `insights`. `clear` appears as a `<command-name>` in local transcripts.
- V2. CLI: `--bg`/`--background` ("Start the session in the background and return immediately. Prints the id that `claude attach`, `logs`, `stop` and `rm` take; `claude agents` lists them. With --resume <session-id>, continues that session in the background under the same ID"), `claude attach <id|name>`, `claude agents` ("Manage background agents"), `--fork-session`, and a `--bg-pty-host` (Claude's own PTY host).
- V3. https://code.claude.com/docs/en/agent-view says: "Background sessions don't need any terminal open to keep working. A separate supervisor process runs them"; "background sessions consume your subscription usage the same as interactive sessions"; "Detaching never stops a background session". `claude agents --json` prints `id, sessionId, cwd, state (working|blocked|done|failed|stopped), status (busy|waiting|idle), pid, name`. "A background session reads its settings from the directory it runs in ... This includes env values in project settings". `--settings` and `--mcp-config` carry over when backgrounding. "A background session also runs with the `PATH` of the shell you dispatched it from" (no other variable is listed). v2.1.196: "Background shell commands survive the session's process being stopped, restarted, or updated, including on Windows". v2.1.285: `claude --resume` on a running background session attaches to it in the same terminal. An unattached idle session's process stops after about an hour and restarts from its transcript on attach. The page has Windows notes (stale `daemon.lock`, ambiguous `←`), so Windows is supported.
- V4. Local transcripts (810 files; the 120 newest scanned, versions 2.1.319 to 2.1.326). Line types include `permission-mode` `{"permissionMode": "auto"|"plan"|"dontAsk", "sessionId"}` and `mode` `{"mode": "normal"}`, written in a group with `last-prompt` and `ai-title` about once per prompt; `ai-title` `{"aiTitle": "...", "sessionId"}` (1,146 lines); `queue-operation` `enqueue|dequeue|remove`. User text tags include `<bash-input>`, `<bash-stdout>` and `<local-command-stdout>`. Tool names seen include Bash, Edit, Write, PowerShell, Agent, AskUserQuestion, EnterPlanMode, ExitPlanMode, CronCreate and TaskStop. `TodoWrite` appears in 1 of 810 transcripts (`{"todos":[{"content","status","activeForm"}]}`); `TaskCreate` and `TaskUpdate` exist in the binary but in no transcript.
- V5. `.hivemind/usage/<term>.json` keys: `v, term, received_at, session_id, version, model, effort, context_window, cost, exceeds_200k_tokens, rate_limits`. There is no permission mode.

OpenCode (MIT; `LICENSE` reads "Copyright (c) 2025 opencode"; `packages/ui/package.json` has `"license": "MIT"`).

- V6. `packages/ui/src/theme/` holds `color.ts` (290 lines), `resolve.ts` (561), `types.ts` (75) and 36 JSON themes in `themes/`, each `{name, id, light, dark}` with a `palette` (`neutral, ink, primary, success, warning, error, info`, optional `accent, interactive, diffAdd, diffDelete`) and `overrides`. `resolveThemeVariant(variant, isDark)` produces every token the theme mapping uses (checked by name): `background-base`, `background-stronger`, `surface-raised-base`, `surface-raised-strong`, `surface-raised-stronger`, `surface-weaker`, `surface-base-hover`, `surface-base-active`, `border-weak-base`, `border-strong-base`, `text-strong`, `text-base`, `text-weak`, `surface-brand-base`, `surface-brand-hover`, `text-on-brand-base`, `border-interactive-focus`, `icon-critical-base`, `surface-critical-weak`, `icon-success-base`, `surface-success-weak`, `icon-warning-base`, `surface-warning-weak`, `icon-info-base`, `surface-info-weak`, `text-diff-add-base`, `text-diff-delete-base` and `syntax-*`. `types.ts` contains inline comments and v2 types, which the copy drops.

What gets ported (phase in brackets).

- Theme catalog mapped onto Hivemind tokens, terminal and diff colours from tokens [1].
- UI font and code font settings; honour the OS reduced-motion setting [1].
- Update check on click, clear states, build now and restart later, cross-process lock, "What's new", stale-server notice, busy warning [2].
- Keep Claude sessions running through a restart, through Claude's own background sessions [4]. Decision Q2.
- Saved Always rules list with delete; auto-approve switch in Desktop [3].
- Chat titles from `ai-title` in the Chats dialog [3].
- Split diff view [3].
- Comment on a chat diff line, sent to the composer [3].
- Slash command list route [3] and picker in the composer [5].
- Prompt history and saved drafts [5].
- Find in chat and jump to a prompt [5].
- Quote selection; fold long user messages; group runs of tool rows [5].
- Clickable file paths in chat text [5].
- `!` shell mode in the composer, shown in the chat [5].
- Open in editor in the file viewer [5].
- Syntax highlighting in Markdown code blocks [3]. Needs a dependency; decision Q3.
- Hivemind's own PTY daemon [6]. Designed and deferred; decision Q2.

Not ported.

- Toolbar buttons for `/compact`, `/clear`, `/export`, `/btw`, `/rewind`, `/copy`, `/rename`, `/context`, `/usage`, `/model`, `/effort`, `/plan`: Claude Code has each (V1); the slash picker reaches all of them with one menu.
- Mode chip (plan, auto, accept edits): `/plan` is in the picker and Shift+Tab works in the Terminal tab; the transcript writes `permission-mode` only about once per prompt (V4), so a chip would show stale state.
- Model chip: `/model` and `/effort` are in the picker; Use Opus or Use Sonnet stays on the Team view.
- Todo pill: `TodoWrite` is in 1 of 810 local transcripts (V4); the chat already shows it as a tool row.
- Goal loop: Claude Code `/goal` (V1) plus Hivemind Autopilot.
- Scheduled prompts: Claude Code `/loops`, `/schedule` and the `CronCreate` tool (V1, V4).
- Fork a session, fork at a message, timeline fork: Claude Code `/branch` and `/fork` (V1).
- Undo, redo, snapshots: Claude Code `/rewind` (V1) plus Hivemind's per-hunk undo.
- Session export and `hm chats` CLI: `/export` (V1); the user does not use the CLI.
- Session import, session share by link, pairing, tunnel, PWA, mobile, SSH and WSL servers: they write into Claude's store or need a non-localhost connection.
- Usage stats CLI and poster: Claude Code `/usage` and `/insights` (V1) plus the usage bar.
- MCP list, skills list, agents list, extensions panel, per-server toggle, permission rules page: Claude Code `/mcp`, `/skills`, `/plugin`, `/permissions`, `/hooks` (V1); the picker lists skills.
- Formatter after edit: a project's own PostToolUse hook does this; Hivemind's hook must stay under 150 ms.
- Install-method detection, release channels, staged rollout, checksummed manifests: they need a hosted release service; Hivemind builds from source.
- Headless run, ACP server, code mode, image generation, voice, providers and API keys, web search provider: they need `claude -p`, the model loop or a paid API.
- Plugin SDK, user theme files: one app, one author; the bundled catalog covers themes.
- Keybinding editor: 13 fixed shortcuts, each with a palette command; Claude's own keys are in `/keybindings`.
- Inbox across workspaces: Home already shows needs-you counts and the bell counts approvals.
- Session pin, mute, archive, date groups: the Chats dialog has search and now titles.
- Back and forward navigation, deep links, native menu, settings search, i18n, debug bar, heap dump, JSON schemas, live story fixtures: low value for one user.
- Timeline presets and width, per-turn changed files, ANSI colours in tool output, math and Mermaid, sources panel, activity chips, queued-message panel, question dock, retry button (Up then Enter does it), CSV and Office previews, file icons, git marks and drag in the file tree, terminal "send selection": low value or fragile; listed for a later task.
- Viewed checkbox and "expand hidden context" in diffs: they need full file contents in every diff caller.
- Worktree list and delete: Hivemind works on the checked-out branch by rule.
- Git init button: GitView already offers "Ask Claude to set it up".
- Streaming text and thinking blocks: not in the transcript.

Phase 1 result (themes, fonts, reduced motion). The 36 OpenCode themes are bundled as JSON and mapped onto Hivemind's tokens by `desktop/src/lib/themes/catalog.ts`. No theme failed the 4.5:1 contrast check of `--text` on `--bg` in dark or light (`desktop/src/test/themes.test.ts`, empty exception list). The lowest ratio is 9.67, Solarized light. The oc-2 theme has override entries that reference variables only OpenCode's newer resolver defines. `catalog.ts` follows each `var(--...)` reference through the overrides and, when it doesn't resolve, uses the same token resolved without overrides. Hivemind stays the default and sets no inline variables, so its stylesheet is unchanged. The terminal, diff and chat accent colours read the variables, so they follow a chosen theme. Reduced motion follows the operating system through one `prefers-reduced-motion` block in `base.css`.

Phase 2 result (update and restart). The update state moved from the server's memory into files in `~/.hivemind/` (`update.lock`, `update.json`, `desktop-build.json`). Three things needed that. A run started from a shell with `hm-dev desktop-update` and one started from the button must not run at once, and a lock file is the only thing both can see. The button must still show the right state after the server restarts, which the old in-memory `_state` could not. And the Desktop needs to know that a build finished while it keeps running, which a "running" flag cannot say. `devcheck` writes the files and never imports the server; the server only reads them and reports `running` from the lock. The server never checks the network on its own. `GET /api/app/update` runs only local git commands. `git fetch` runs on the Check click (`POST /api/app/update/check`), and `git pull` runs only when the user confirms Pull and build, with `--ff-only`, so a diverged checkout stops with git's message and nothing is merged. A request with no body to `POST /api/app/update` still means mode `full`, so an older Desktop keeps working. `--build-only` stops with "Hivemind Desktop is using its program file." instead of closing the app when the running exe can't be moved aside, because closing the app is the thing the build step promises not to do. After a failed install, Try again posts a build. The restart dialog doesn't mention Keep Claude running yet; phase 4 adds it, and until then `keep_claude: true` gets 422.

Decision 10. The repo forbids inline code comments, so a shortcut is not marked in code with a `shortcut:` comment. Each shortcut is a line in the list below, in the form `shortcut: <limit>, <when to upgrade>`. Each docs unit adds the lines for its phase. This follows the plan's recommendation for Q8.

Shortcuts.

- shortcut: themes are bundled only, add user theme files if anyone asks.
- shortcut: bright ANSI colours are shifted copies of the normal ones, use a real 16-colour table if a theme looks wrong.
- shortcut: a shell-started update writes no update.log, read its console.
- shortcut: python_stale compares file mtimes, not content, so a touched file asks for a restart, use a content hash if that gets annoying.
- shortcut: two processes that find the same stale update lock at the same moment can race, use an OS file lock if it ever happens.
- shortcut: a reused Windows process id can keep a crashed update's lock alive for up to 2 hours (the lock's age limit), delete `~/.hivemind/update.lock` by hand.
- shortcut: GET /api/app/update runs four local git commands per call without a cache, cache the result if the 60-second poll ever shows up as slow.
- shortcut: the bare names auto-approve.json and trusted.json are locked for shell writes in every folder, not only the Hivemind home, narrow it if a project needs such a file.
- shortcut: plugin commands and plugin skills are not listed, read ~/.claude/plugins if the picker misses them.
- shortcut: the built-in list is fixed to Claude Code 2.1.326, refresh it when Claude Code adds commands.
- shortcut: find searches only the loaded window of the chat, load earlier messages first.
- shortcut: path links come only from inline code spans, not plain text.

Phase 3 result, A0 (lock the approval control files, commit 2ebea48). The A1 plan review found that an agent could turn auto-approve on for any length of time with a shell redirect, and that mod mode lifted every lock on the global control files. A0 shipped first and alone. Agents cannot write the auto-approve flag, `trusted.json` or the saved approvals folder with file tools or shell commands, also in a trusted workspace. `trust.touches_control` decides, and the hook keeps a deny with the reason `trust.CONTROL_ONLY` (`policy.CONTROL_LOCKED` is the same string) instead of bypassing it in mod mode, and also when the policy itself crashes. `hm trust off` and `hm auto-approve off` stay allowed, and free text in `hm task log N "..."` that only names these files is allowed. This narrows mod mode, which the user was told (Q9). The security review ran three rounds and found these gaps, each closed with tests in `tests/test_policy_control_lock.py` and `tests/test_trust.py`:

- Before the rounds: the A1 plan review showed the lock depended on the home folder being named `.hivemind`, so a custom `HIVEMIND_HOME` passed. The lock now compares against `paths.global_home()`.
- Round 1: in mod mode the lock was only as strong as a literal name match. Windows file spellings (trailing dot or space, `::$DATA`, `\\?\`, 8.3 names), shell spellings that split the name (quotes, backslashes, wildcards, variables, `$(...)`) and reordered `hm` or Python API calls (`hm auto-approve --hours 72 on`, `from hivemind.approvals import set_auto`) all got through. `HIVEMIND_HOME=... uv run pytest` was a false positive.
- Round 2: file-tool spellings (Windows paths, 8.3 short names) were fixed. Still open after it: a backtick inside double quotes, an `Approve` that passed in mod mode, writes that name the home folder, a tilde in file paths, the `cli.main` Python API, and a newline that slipped past the `hm task log` exemption. A quadratic regex (`EXEC_TARGET_RE`) from before A0 was also found.
- Round 3: a false positive on a variable path, an escaped-space redirect, a `cd` chain into the home folder (narrowed to `cd` into the home first, then the control name) and plain `HIVEMIND_HOME` words.

Residual risk, in plain words. The hook sees only the command text. A script an agent runs (`python x.py`, `node`, an npm script) can still build the path to a control file inside the running process and write it, and no text check can see that. For auto-approve, the bounds in `approvals.auto_until()` are the real limit: it ignores a flag that is not finite, is more than 72 hours (plus a minute) away, is over 4 KB, was set in the future, or lasts longer than 72 hours from its `set` time. A script can hold auto-approve on for at most 72 hours. `trusted.json` and `always.json` have no such bound, so a script could still add a trusted workspace or an Always rule (the same limit as in the mod mode decision of 2026-11-12). The docs must not say agents cannot reach these files.

Phase 3 result, A1 (saved Always rules and the auto-approve switch, commit 48b409a). Security lists the workspace's Always rules with Remove and has an Auto-approve section with Turn on and Turn off. The status bar shows a chip while it is on or when its state cannot be read. The reader rejects non-finite, huge, oversized (over 4 KB), future-set and clock-back files, and a huge integer that overflowed the float conversion was the reviewer's blocking finding. `remember` and `forget` change `always.json` under `always.lock`. `decide()` writes the decision first and then tries to save the rule, so the approval is answered even when the lock is busy or the disk write fails, and the API reply says the rule was not saved.
Decision 11. Turn on uses a small modal inside `SecurityView.tsx` instead of the shared `prompt()` dialog. `prompt()` has no default value (the plan wants 1 hour pre-filled) and no place to show the server's 422 text for a bad number of hours.

Phase 3 result, the rest. Chat titles (a75b119) read the last `ai-title` or `custom-title` line, cut to 120 characters. Side by side diffs (9580b6a) are a `diffStyle` setting in the store, with buttons in Source control and palette commands; the chat's Changes panel follows it. Commenting on a chat diff line (49f3d3f) puts a sentence in the composer and sends nothing. The slash command list (bd1df4d) is a route only, and the composer picker comes in phase 5. Code highlighting (7b06705) uses highlight.js with 15 languages and skips blocks over 50,000 characters.

About the built-in list: `src/hivemind/slash.py` holds the names and descriptions but no version number. The 2.1.326 in the shortcut above comes from fact V1 in this file, which read the installed binary, V1 also names `schedule`, `voice`, `insights` and some aliases, which `BUILTIN` leaves out.

Phase 5 result (chat composer and chat view). The commits are 8c681dd (slash picker), 7927962 (find in chat and the Prompts menu), 8f170f5 (quote, fold and group), 62d008e (prompt history and drafts), e99db5d (`!` shell mode), 4a68f6c (clickable file paths) and 31d676d (Open in editor from the file viewer). No phase 5 code writes a file. Open in editor starts the user's editor and writes nothing. The by-hand steps of section 12 (P5-5 and P5-7) are not recorded here. The deviations and limits below are the ones found while building.

- AskUserQuestion and ExitPlanMode tool rows are never grouped. A run of finished tool rows collapses into one row, but these two rows carry the question or the plan the user may still need to read or answer, so `groupable` excludes every tool in `INTERACTIVE`.
- `isSlashCommand` in `lib/chat.ts` also returns true for a single-line message that starts with `!`. `ChatView` therefore shows no `Sending…` bubble for a `!` message, the same as for a slash command. The text is typed as keystrokes so that Claude Code enters its shell mode.
- A `! cmd` item in the transcript has origin `other`. `chatlog.py` builds it from the `<bash-input>` tag Claude Code writes, and it is not a plain prompt. The command's `<bash-stdout>` and `<bash-stderr>` become an output notice cut to 2,000 characters.
- File path links are code spans only. The path pattern in `components/Markdown.tsx` requires an extension of 1 to 8 letters or digits, so it also links bare names like `v1.2.3`, which the spec's pattern does too. Plain text is not linked (see the shortcut above). The Files tree does not expand to the opened file, so the viewer shows it and the tree stays as it was.
- The `files:open` bus event is held for 5 seconds when no listener is mounted. A path click in the chat switches to the Files view, and `FilesView` may not be mounted yet when the event is emitted, so `bus.ts` keeps one pending `files:open` and hands it to the first listener that subscribes within `HELD_MS`. A later subscriber gets nothing, and only the newest pending event is kept.
- A draft is saved 300 ms after the last change and is not flushed on unmount. Closing the composer inside that window loses the last keystrokes. Sending clears the draft at once.
- Open in editor, when no editor is found, opens the folder instead of running a risky file type. The route calls `editor.open_path`, which falls back to `editor.open_default`, and `open_default` replaces a file whose extension is in `RISKY_EXTENSIONS` with its parent folder. The button says so through the toast (`Opened in default app.`) and cannot start a script or program.

## 2026-11-21 Claude accounts (task 18)

Task 18 lets Hivemind Desktop hold several Claude accounts as separate `CLAUDE_CONFIG_DIR` folders and switch the manager terminal between them in one click, resuming the same conversation. Hivemind never reads or stores login tokens. The contracts are in PLAN.md under "Claude accounts (task 18)"; the plan is `.hivemind/plans/0018-switch-between-claude-accounts-in-hivemi.md`.

Verified facts (2026-11-20).

Claude Code 2.1.330 (`~/.local/share/claude/versions/2.1.330`), read with `grep -a` and never run.

- V1. The binary contains "CLAUDE_CONFIG_DIR or ~/.claude" in several places. It also contains "CLAUDE_CONFIG_DIR) is not an absolute path" and "CLAUDE_CONFIG_DIR is empty or relative here, so the config directory is worked out from each of three folders". Hivemind always sets an absolute path.
- V2. The binary says "CLAUDE_CONFIG_DIR set in user or managed settings is honored". So a copied `settings.json` must drop `env.CLAUDE_CONFIG_DIR`, or the new account could point back at the default folder.
- V3. `.credentials.json` and `.device-keys.json` appear next to each other in its file list, so both count as login files.

Local layout (names only, no values; `.credentials.json` was never opened).

- V4. `~/.claude` holds `.credentials.json`, `projects`, `plans`, `plugins`, `skills`, `file-history`, `hooks`, `mods`, `dev-mods`, `settings.json`, `CLAUDE.md`, `policy-limits.json`, `remote-settings.json`, `sessions` and other files.
  - `mods` and `dev-mods` hold Claude Code mods (themes, panels, hooks). The binary names `dev-mods/`. They are not shared, copied or classed as never linked until a by-hand check shows whether they load from `CLAUDE_CONFIG_DIR`.
  - It has no `agents` or `commands` folder, so setup creates the link targets first.
  - `settings.json` hook commands use absolute paths into `~/.claude` (for example `node "C:\Users\...\.claude\notify-plus.js"`), so a copied `settings.json` keeps working.
- V5. `~/.claude.json` has `oauthAccount` with the keys `emailAddress`, `displayName`, `organizationName` and others, and `mcpServers` holds only `hivemind`. `~/.claude/.claude.json` exists but has no `oauthAccount`. With `CLAUDE_CONFIG_DIR` unset, `connect.claude_json()` reads `~/.claude.json`.
- V6. `~/.claude-mem` holds `settings.json`, `claude-mem.db`, `chroma` and `.env`. It has no `.claude.json`, so `.claude.json` is what marks a folder as a Claude Code folder, and the names `mem` and `default` are reserved.

Hivemind.

- V7. Desktop runs one instance (`lib.rs:187`, Tauri `single-instance`). Two windows can only be Desktop plus `hm serve --dev` in a browser, or two servers.
- V8. `TermSession` ids are 12 hex characters. `create(replace=True)` closes the old manager and deletes its chat state file (`terms.py:247-255, 271-286`).
- V9. The hub watches `~/.hivemind/workspaces.yaml` and `defaults.yaml` only when they exist (`hub.py:129-140`), so a file created later is not watched until restart.
- V10. The test fixture `isolated_home` (`tests/conftest.py:64-84`) sets `HIVEMIND_HOME` and `CLAUDE_CONFIG_DIR` to temp folders but not `HOME`. Account folders therefore need their own override, or tests would create `~/.claude-x` in the real home folder. A test that deletes `CLAUDE_CONFIG_DIR` makes `claude_home()` the real `~/.claude`, so it must also patch `Path.home`. No test deletes it today.
- V11. On PreToolUse the hook turns every `Approve` that is not GitHub related into "no decision" (`hook.py:464-471`; see the 2026-11-12 decisions above). Anything that must be enforced is a plain-string deny placed before every Approve. In mod mode a plain deny that is not a control deny is bypassed and recorded as `bypassed` (`hook.py:464-466`); a control deny stays (`hook.py:461-463`).

Claude Code, login.

- V12. The binary contains `claude auth login` and `claude auth login --console` ("Run `claude auth login` at your shell prompt"). It is a shell subcommand, not an interactive session. `claude /login` would start a session with the workspace as its folder. How `claude auth login` behaves in a fresh folder is checked by hand once a second account exists.
- V13. SessionStart writes `.hivemind/session.json` for a top-level session without a client (`hook.py:348-355`), and `launch.claude_args` resumes it when no session id is given (`launch.py:43`). A login that ran as a session would therefore hijack the next manager start.

Hivemind, continued.

- V14. `uiprefs.save_ui_prefs` swallows `OSError` (`uiprefs.py:15-21`), so a write can fail silently. `accounts.use` re-reads the value to catch that.
- V15. `TermManager.create` closes a running manager (`terms.py:245-247`) before it builds the new argv, so any error raised after that leaves the workspace with no manager. The account folder check moves in front of the close.
- V16. Auto-memory follows the config folder. The config home is `var et=_(()=>(zxt()??i(O(),".claude")).normalize("NFC"),zxt)` with `function zxt(){return process.env.CLAUDE_CONFIG_DIR}`. The memory base is `function MCt(){if(process.env.CLAUDE_CODE_REMOTE_MEMORY_DIR)return process.env.CLAUDE_CODE_REMOTE_MEMORY_DIR;return et()}`, and the default memory path is `si(A,"projects",k,Vh)` with `A=MCt()` and `var Vh="memory"`. So it is `<CLAUDE_CONFIG_DIR>/projects/<sanitized cwd>/memory/`, which the `projects` link shares. The setting's own description says "When unset, defaults to ~/.claude/projects/<sanitized-cwd>/memory/". The `autoMemoryDirectory` setting would override it, and `~/.claude/settings.json` has no such key.
- V17. Imports in the user `CLAUDE.md` load with no approval dialog. The loader reads it with `Rie(vr,"User",Y,!0,0,…)` (includeExternal `true`), and `Rie` computes `Y=g&&(o!=="User"||K0n())` with `function K0n(){return Ni()!=="local-agent"}`. So imports outside the workspace load unless Claude runs as `local-agent`, and Hivemind's terminals run the interactive CLI. Only project files need `hasClaudeMdExternalIncludesApproved`. The import parser is `/(?:^|\s)@((?:[^\s\\]|\\ )+)/g` with `N.replaceAll("\\ "," ")` and a `#` cut. It accepts paths starting with `./`, `~/`, `/` or `[a-zA-Z0-9._-]` (so `C:/…`). A backslash ends the path except in `\ ` (an escaped space), so Windows paths must use forward slashes. Resolution: `if(r.startsWith("~/"))return pn(A(u(),r.slice(2)))` with `import{homedir as u}from"os"`, and an absolute path is normalized. Imports nest at most 5 deep (`l7o=5`). The same function skips a user `CLAUDE.md` that is a symlink (depth 0) or has `nlink>1` when `Y` is false: `if(o==="User"&&!Y)…if(h===0&&Xe.isSymbolicLink()||(Xe.nlink??1)>1&&Xe.isFile())return[]`.
- V18. claude-mem 15.14.0 (`~/.claude/plugins/cache/thedotmack/claude-mem/15.14.0`, grep only): its data folder is `os.environ.get("CLAUDE_MEM_DATA_DIR") or os.path.expanduser("~/.claude-mem")`. Its scripts read `process.env.CLAUDE_CONFIG_DIR||join(homedir(),".claude")` for `projects`, `plugins/marketplaces/thedotmack` and `settings.json`. `~/.claude` has no `rules` and no `tasks` folder, and `~/.claude/projects/<enc>/memory/` exists for this workspace (names only).

Decisions.

1. An account is a folder `<accounts_root>/.claude-<name>/`. `accounts_root` is `HIVEMIND_ACCOUNTS_ROOT` or `Path.home()`. `default` is implicit (no folder entry, `CLAUDE_CONFIG_DIR` inherited unchanged), so nothing changes until a second account exists. Names are lowercase (`^[a-z][a-z0-9-]{0,23}$`), not `default` and not `mem`.
2. The list lives in `~/.hivemind/accounts.json`, because the hook reads it and the standard library has no YAML parser (`trusted.json` and `auto-approve.json` are JSON for the same reason). The active account is `claude_account` in `~/.hivemind/ui.yaml`.
3. Shared folders: `projects`, `plans`, `plugins`, `skills`, `agents`, `commands`, `file-history`. Windows uses directory junctions (no admin), other systems use directory symlinks. `settings.json` is copied once (minus `env.CLAUDE_CONFIG_DIR`). `CLAUDE.md` is written once as one import line of the default `CLAUDE.md` (`@~/.claude/CLAUDE.md`), so later edits reach every account (V17); a path the import parser can't read falls back to a one-time copy. Auto-memory needs nothing extra because it lives inside `projects` (V16). `.claude.json`, `.credentials.json`, `history.jsonl`, `policy-limits.json`, `remote-settings.json`, `sessions`, `daemon` and the rest are never linked. `mods` and `dev-mods` stay unshared until checked by hand. Files are copied, not linked, because atomic saves break hard links and file symlinks on Windows need admin or Developer Mode.
4. Removing an account deletes Hivemind's entry and the links only, never the folder, `.claude.json` or the login, and never with `shutil.rmtree`.
5. Renaming changes the name only. The folder keeps its name, because moving a folder under a running Claude is unsafe.
6. Every terminal Hivemind starts gets the active account's `CLAUDE_CONFIG_DIR` (manager, shells, command terminals); the login terminal gets the account being logged in; shells keep the account they started with. Whenever Hivemind overrides `CLAUDE_CONFIG_DIR` it also sets `HIVEMIND_CLAUDE_BASE` to the original value (empty when it was unset), and `accounts.default_home()` and the policy read it, so the default home stays reachable from inside an account shell. The login terminal runs `claude auth login`, never a Claude session.
7. A switch sets the active account, then restarts every live manager terminal in this server with `--resume <its session id>`. The Desktop shows the busy warning first, only when Claude is busy somewhere. Restarts go through `accounts_api._restart_manager`.
8. Usage per account: `TermSession.account` records the account of each manager, and `GET /api/accounts` copies the newest `rate_limits` of each live manager into `~/.hivemind/account-usage.json`.
9. The limit toast is never automatic. At 100% in a window whose reset is in the future, Desktop shows one sticky toast offering a click to the least-used other account.
10. The account label is the email from that folder's `.claude.json` (`oauthAccount.emailAddress`), falling back to the name. `.credentials.json` is never opened; a test checks it.
11. Security. `accounts.json` gets a path-based hard lock, also in mod mode. `hm account add|use|rename|remove|login` is denied to agents, also in mod mode. Every registered folder counts as Claude settings (an Approve reason at parity with `~/.claude`, dropped by the hook like today). Login files and reading, copying or searching a whole Claude folder are hard denies with `LOGIN_REASON`; mod mode bypasses them like every other non-control hard deny.
12. Shortcuts are recorded in this file (the repo forbids inline code comments), in the form `shortcut: <limit>, <when to upgrade>`.

What follows the active account (short form).

- Follows it: the terminals Hivemind starts (`CLAUDE_CONFIG_DIR` plus `HIVEMIND_CLAUDE_BASE`), `hm connect` registration of the `hivemind` MCP server (per account `.claude.json`), `/api/claude/status` and `/api/claude/connect`, and the status line settings read for a manager (`settings_arg(root, home)`). Hook processes inherit `CLAUDE_CONFIG_DIR` from the running `claude`, so the status line chain follows by itself.
- Does not follow it: every server-side reader of Claude's folders (transcripts, resume, chat transcript checks, plans, the slash list, plugins, `claude_mem_installed`). They use `paths.claude_home()`, the default home, and the shared links make every account's chats land there.
- Covers every registered account, active or not: the policy's Claude folders (`_global_places`, login-file and Claude-folder denies) and the control locks for `accounts.json` and `hm account` writes.
- Frozen, default account only: `tui/`, `launch.up`, `launch.launch_manager`, `hm up` and the Zed tasks.

Out of scope (later options): auto-switch; per-workspace accounts; swapping `.credentials.json`; `CLAUDE_CODE_OAUTH_TOKEN` or setup-token env vars; copying user MCP servers; reading Claude's own cached usage from `.claude.json`; account badges per Shell tab.

### Shortcuts

- shortcut: `settings.json` is copied once when an account is added, so later changes to the default one (hooks, plugins turned on or off) do not reach it; copy again (Repair after deleting the copy) or link it if that gets annoying.
- shortcut: an account's `CLAUDE.md` is one import line of the default `CLAUDE.md`, so text added below that line (for example through `/memory` while on that account) reaches only that account; edit `~/.claude/CLAUDE.md` to change every account, or move such text there.
- shortcut: user rules (`<config>/rules`) and Claude Code's task lists (`<config>/tasks`) are not shared because neither folder exists today; add the folder to `SHARED` if one appears.
- shortcut: only the `hivemind` user-scope MCP server is registered in a new account, other user-scope servers in the default `.claude.json` are not copied; copy `mcpServers` at add time if anyone has more.
- shortcut: per-account usage is the last value seen from a manager Hivemind started, so usage from a plain terminal or claude.ai is not counted; read Claude's own cache if that matters.
- shortcut: an account removed while another Hivemind server or the user's own terminal runs Claude on it loses its links under that Claude; check other servers if it ever happens.
- shortcut: the login-file and Claude-folder rules are a denylist, so code that builds the path from pieces at run time (`python -c` joining strings, an env var set in an earlier call) still gets past them, as with every other policy rule; Claude Code's own permission prompts remain the backstop.
- shortcut: when `hm serve` itself starts inside an account shell, `/api/claude/*` and Repair for the default account run `claude mcp` with the server's env, which is that account's; start the server from a plain shell, or pass the base through `connect` if that ever matters.
- shortcut: the frozen TUI, `hm up` and the Zed tasks always use the default account; give them the active account if anyone uses them with a second account.
- shortcut: the account's own `plansDirectory` setting is ignored by the Plans view, which reads the default `settings.json`; read the active account's settings if two accounts ever differ.
- shortcut: a turn that was running is stopped by a switch, not moved; use Claude's background sessions if switching mid-turn becomes common.
- shortcut: the `os.readlink` fallback in `remove` ignores a relative stored link target, because Hivemind always writes absolute ones; resolve a relative target against the link's folder if a hand-made relative link shows up.
- shortcut: the email cache is unlocked and cleared once it passes 64 entries; lock it or use a bounded cache if threads ever race on it.
- shortcut: `setup` raises `FileExistsError` when a shared target name exists as a file in the default home, and add and Repair stop with that error; rename or delete the file by hand, or move it aside in `setup`.
- shortcut: adding a folder that can't be listed (any `OSError` other than not found) counts as not adoptable, and the add is refused; show the error text instead of the generic refusal if people hit it.
- shortcut: `hm account remove` and `rename` run from a shell can't see or update the sessions of a running Desktop, so the 409 for an account in use only covers the server that is asked; ask the running server through its API if that bites.
- shortcut: the login rules treat the working folder as an operand only for content searches with no path, because Claude Code moves the shell back into the workspace when a `cd` leaves it; extend that to other commands if Claude Code stops doing so.
- shortcut: the login rules cost a few ms more when the working folder has an 8.3 short name; cache the resolved form per working folder if the hook budget ever suffers.
- shortcut: interpreters that build a path at run time (`python -c` joining strings, PowerShell `[Environment]::GetFolderPath`, `${...}` provider syntax with an 8.3 name) get past the text rules, so the hard deny is not a guarantee against a hostile agent; Claude Code's own permission prompts remain the backstop.
- shortcut: on Windows a bare `/` or `\` token is never treated as a drive root by the login rules (so `tr /`, `cut -d/` and `cmd /c` flags pass), also in PowerShell where it means the drive root, and a bare `/c` with no trailing slash stays a flag although Git Bash reads it as `C:\` (`tar -C /c "Users/<you>/.claude-work"` passes); other rules still deny `rm -rf /`, and `/c/`, `/cygdrive/c` and `/mnt/c` are mapped; pass the tool name into the login rules and map these per shell if an agent ever copies a folder that way.
- shortcut: the login rules split a command on `( ) ; | &` before they read quotes, so a quoted path in a segment that also holds a quoted `(`, `;`, `|` or `&` (`cp -r "~/.claude-work" "/tmp/(x)"`) falls apart and passes; tokenize with a quote-aware lexer if an agent ever does that by accident.
- shortcut: the login rules don't follow shell variables, ANSI-C quoting (`$'\x65'`), line continuations or extglob (`.@(json)`), so `D=~/.claude-work; cp -r $D x` passes; these need a deliberate evasion, and Claude Code's own permission prompts remain the backstop.
- shortcut: a link past the 64th token of a command is not resolved, so padding a command before a link to a Claude folder passes; lstat every token if the hook budget allows it.
- shortcut: a piped `grep -r` counts as a stdin read, so it passes when the working folder is inside a Claude folder; drop `-r` and `-R` from the stdin case if that ever matters.
- shortcut: a recursive wildcard search counts as recursive only with a separate `/s`, `-r`, `-R`, `--recursive` or `-Recurse` switch, so combined flags (`-rn`) or xcopy's `/e` get the exact-folder check only; parse combined flags if that ever matters.
- shortcut: `findstr /i "/c/" src` can still be a login deny, because a flag before the pattern hides which operand is the pattern; name the search folder another way if it happens.
- shortcut: running Hivemind's CLI by file path is denied for `python <path>/hivemind/__main__.py`, `cli.py`, the package folder and `-m src.hivemind`, but not for `uv run <path>/__main__.py` or a relative entry file after `cd src/hivemind` (`python cli.py account use x`); join the target with the cwd in `_hook_run` if an agent ever tries it.
- shortcut: the first operand of a search is taken as its pattern and skips the login path checks unless `-e`, `-f`, `--regexp`, `--file` or a Select-String `-Path`/`-LiteralPath`/`-Pattern` gives the pattern, so flag clusters (`grep -retoken C`), `--reg=`, `sed --expression=` and `awk --source=` get past it, and `rg -e '/c/' src`, `rg --files-with-matches '/c/' src`, `grep -li '/c/' -r src` and `sls -Pattern '/c/'` are still login denies; mark the value of a pattern flag as the pattern if agents hit either side.
- shortcut: every write to a file named `.hivemind/accounts.json` is a control deny, also inside a workspace's own `.hivemind`, and a command that names that file and has any `>` (`cat ~/.hivemind/accounts.json 2>/dev/null`, a heredoc that writes a test file holding that text, a `git commit -m` that names it) counts as a control write in both modes; use the Read, Write and Edit tools, or narrow the rule to the Hivemind home if a workspace ever needs such a file.
- shortcut: the login rules don't map doubled-backslash UNC forms from Bash (`"\\\\localhost\\C$\\..."`), upper-case `/MNT/c`, or other loopback names (`\\127.0.0.2\C$`, `\\[::1]\C$`); these need deliberate effort, and mod mode bypasses the login rules anyway; collapse separator runs in `_canon_tok` if one shows up.
- shortcut: `git grep '/c/'` and `git log -S '/mnt/c'` can be login denies, because only rg, grep, findstr, Select-String, awk and sed patterns are known as patterns; add git's search forms if agents hit it.
- shortcut: on macOS and Linux `tar -C/ home/<you>/.claude-work` passes, because a short `-X` flag value under 2 characters is dropped to avoid false positives; check `-C/` alone if that ever matters.
- shortcut: the macOS and Linux symlink branches (`_link`, `_unlink`, the symlink checks in `remove` and `check`) have not run on a real machine, only through tests that fake them; run K0(b) and section 11 there before relying on them.

Manager decisions during the build.

- `hm watch note` with a target that names the home folder now denies with the login reason (`LOGIN_REASON`), like any other command that names it. Test: `test_watch_note_naming_the_home_folder_is_a_login_deny` in `tests/test_security.py`.
- The timing test for a 64-token command (`test_a_check_of_64_existing_paths_stays_fast` in `tests/test_accounts_policy.py`) allows 25 ms per check, scaled by `HIVEMIND_PERF_SLACK`. It measures `_login_deny` alone, in a loop of 20.
- A switch skips managers already on the target account: they are not restarted and not listed in `restarted`. Test: `test_switch_leaves_a_manager_already_on_the_target` in `tests/test_server_accounts.py`. The Desktop busy confirm also ignores a busy workspace that is already on the target.

### By-hand checks

Nothing below has run yet. Each result goes here when it does, with the fallback that ran, if any.

Section 11 of the plan (no second account needed), not run yet. `hm serve` refuses to start inside Claude Code, so the build could not start it for the browser checks, and the first run by the user is the check. The scratch setup is `C:\temp\hm18\app` with `HIVEMIND_ACCOUNTS_ROOT=C:\temp\hm18\home`, `uv run hm serve --dev` and `pnpm dev` in `desktop/`.

1. The chip shows the email, and its menu shows the active account and `Add account…`.
2. Add account `test`: junctions for each shared folder (`dir /AL`), a copied `settings.json` and a `CLAUDE.md` whose only line is `@~/.claude/CLAUDE.md`. A `Log in: test` terminal opens with the `claude auth login` prompt, and `.hivemind/session.json` of the scratch workspace keeps its modified time. The row says `⚠ Not logged in` and a switch to it shows the login message.
3. Delete `.claude-test\plans`: the row says `⚠ Needs repair`, Repair brings it back and `~\.claude\plans` is untouched.
4. Rename `test` to `spare`: the folder name stays, and adding `test` again is refused.
5. Remove `spare`: the junctions go, the folder and `.claude.json` stay, and the file count in `~\.claude\projects` is the same before and after.
6. `hm account list` and `hm account add x --no-login` in a shell: the chip updates within seconds.
7. In the manager chat, writing `~/.hivemind/accounts.json`, running `hm account add y` and `rg token` in the account folder are denied with no approval card, and the Read tool on the account's login file is denied.

K0 checks of section 12 (run by the user with both accounts on the same build, on Windows with the real home, after section 11), not run yet. K0(a) and K0(b) come first, because K0(a) adds and logs in account B and K0(b) restarts Windows.

- K0(a): a chat started on the default account resumes on B with the same session id and full history, with no API error and `/rewind` listing the old checkpoints. A word stored only in `~/.claude/CLAUDE.md` and a word stored only in auto-memory both reach a new chat on B, and an edit to `~/.claude/CLAUDE.md` made after the switch reaches B too. Fallbacks: resume fails, build the handoff prompt (F-a); `CLAUDE.md` word missing, go back to a one-time copy; memory word missing although the file is in B's `projects`, record it as a Claude Code setting.
- K0(b): each folder keeps its own login, also after a Windows restart. `claude auth logout` in a shell on B leaves A logged in, and Log in again finishes in B's fresh folder (this is also the check of `claude auth login` in a fresh folder). Fallback: refuse add and switch with 412 and hide the account rows.
- K0(c): plugins, hooks, agents, commands and mods load on B through the junctions and the copied `settings.json`; `/plugin install` on B appears on A. Fallbacks: move a failing folder from `SHARED` to `COPIED`, or add `mods` and `dev-mods` to `SHARED`.
- K0(d): the usage bar shows B's numbers after a switch and they match `/usage` on B, and the chip menu shows A's last known and B's current numbers. Fallback: `_record_usage` becomes a no-op (F-d).
- K0(e) to K0(h), optional: the `hivemind` MCP tools appear in B's chat; the first start on B in a workspace shows the trust prompt once; removing and adding B again needs no new login; `hm account list` in a shell on B shows the default home for the default row.

## 2026-11-21 Hive glass UI overhaul (task 19)

Task 19 rebuilds Hivemind Desktop's UI on the Hive glass design system in `docs/design/hive-glass/` and makes the chat behave like the Claude terminal. The contracts are in PLAN.md under "Hive glass shell (task 19)" and "Chat parity (task 19)"; the plan is `.hivemind/plans/0019-hive-glass-ui-overhaul-of-hivemind-deskt.md`. The work builds on task 18 (commit 00e53cf). The TUI is frozen and untouched.

The user's requirement for the chat, verbatim: "Something important to note is getting the chat working. Since I want it to mimic the smoothness and all the features that the terminal provides. Also give an option for terminal, but I need the chat to pass all tests and for it to run exactly like the terminal along with all of the terminal commands to work aswell."

Verified facts (code read for the plan, 2026-11-21).

- Fact 1. Pre-paint reads the saved theme and sets `data-theme=light` before render, then `applyCachedTheme()` (`desktop/src/main.tsx:9-19`). Styles are imported in this order: xterm.css, `styles/tokens.css`, `styles/base.css`.
- Fact 2. The store has the view ids at `desktop/src/store.ts:5-20`. Defaults are view "home", theme "dark", themeId "hivemind" and panelMode "right". `openWorkspace` switches home to "team" (`store.ts:136`). The persisted key is `hivemind.app` with no version or migrate (`store.ts:173-193`).
- Fact 3. `VIEWS` has 15 entries with id, title, icon, needsWorkspace, shortcut and group (`views/registry.ts`). ViewHost falls back to home without a slug.
- Fact 4. `useTheme()` sets the dataset theme, calls `applyTheme` and writes the font variables (`components/Workbench.tsx:24-48`). The shell markup is TitleBar, ActivityBar, main, Splitter, the panel with `<TerminalPanel key={slug}>` hidden by `display:none`, StatusBar, palette, dialogs, watchers and toasts (`Workbench.tsx:118-145`). The grid rows are titlebar, 1fr, statusbar (`components/Shell.css:1-10`).
- Fact 5. `--titlebar-h` is also used by the palette (`CommandPalette.css:7`) and `--statusbar-h` by toasts (`Toasts.css:4`). `.menu-pop` has its base style in `views/scm/scm.css:152`.
- Fact 6. Legacy tokens: fonts, radii, `--titlebar-h` 36, `--statusbar-h` 24 and `--activity-w` 52 (`styles/tokens.css`, 101 lines). `base.css` defines body, `:focus-visible`, scrollbar, `.btn`, `.input`, `.badge`, `kbd`, `.card`, `.view-header`, `.empty`, `.table`, `.list-item`, `.section-title` (uppercase) and `.hex-bg`, and a reduced-motion block.
- Fact 7. `listThemes()` returns Hivemind first, then 36 palettes (`lib/themes/catalog.ts:32-37`). `themeVars(id, dark)` returns null for hivemind and unknown ids (`:143-147`). `applyTheme` and `applyCachedTheme` treat `dataset.theme !== "light"` as dark (`:159-183`). The theme tests check the first entry, 37 entries and `--text` on `--bg` at 4.5:1 (`test/themes.test.ts`).
- Fact 8. Settings exports `Section` and `Row`, shows AccountsSection first, and has the Theme and Colour theme selects (`views/SettingsView.tsx`). The xterm theme reads `--term-bg`, `--text`, `--accent` and `--font-mono` and uses a light palette when `data-theme` is light (`terminal/XTermView.tsx`, `themeFromCss`). A MutationObserver on `data-theme` and `style` re-themes and refits (`XTermView.tsx:266`).
- Fact 9. The `terminal:send` handler creates a manager, forces the panel from hidden to right and toasts "Sent to Claude" (`terminal/TerminalPanel.tsx:178-191`). `resumeChat(sessionId)` is at `TerminalPanel.tsx:127`. `sendPrompt(text)` emits `terminal:send` (`lib/workflows.ts:43`). The bus has no `terminal:resume` (`lib/bus.ts`).
- Fact 10. There are 12 fixed shortcuts plus Ctrl+number per view (`lib/shortcuts.ts`). Theme commands are `theme.*` and `theme.id.<id>` (`lib/commands.ts`).
- Fact 11. The window has decorations off, minWidth 900, minHeight 560, backgroundColor `#0d0d0f`, CSP `font-src 'self' data:` and no transparency (`src-tauri/tauri.conf.json`).
- Fact 12. `hm serve` refuses to start under CLAUDECODE, CLAUDE_CODE_ENTRYPOINT or HIVEMIND_DESKTOP (exit 3, `server/run.py:105-116`), so agents cannot drive the real app and use the preview harness instead.
- Fact 13. `hm-dev check` runs `pnpm exec tsc -b --noEmit` and `vitest run` for the desktop. Snapshots and the mouse audit cover the TUI only (`tests/test_mouse_audit.py`).
- Fact 14. About 800 `var(` references and 269 inline style objects are in `desktop/src`. Five CSS files use `text-transform: uppercase`.
- Fact 15. The design package's night theme lives on `:root, [data-theme="night"]` (`docs/design/hive-glass/tokens.css:2`); `--font-sans` and `--font-mono` are near the end of the token block (`:231-232`).
- Fact 16. Tests that depend on class names, all kept: `.view-header .btn.primary`, `.modal-foot button.primary`, `.toast-action`, `.usage-*`, `.chat-*`, `.composer-note`, `.md-*`, `.diff-*`, `.scm-tabs .active`, `.review-tabs button.active`, `.list-item`, `h3.section-title`, `.modal-backdrop`.

Chat parity facts (code read and official pages fetched 2026-11-21: code.claude.com/docs/en/commands, /interactive-mode and /hooks).

- Fact 17. The chat shows the transcript of the same PTY and the composer types into it (`lib/chat.ts:188-196`, `server/terms_api.py:149-160`, `server/terms.py:208-209`). A one-line `/` or `!` message is sent as raw keys then Enter; anything else as a bracketed paste (`lib/chat.ts:184-186`).
- Fact 18. Stop sends `\x1b`; the composer's Esc only closes pickers and resets history browsing (`lib/chat.ts:198-200`, `Composer.tsx:270-276`).
- Fact 19. The terminal is `display:none` under the chat. XTermView drops output until it has a size, then reconnects for a replay (`XTermView.tsx:198-201`, `:297`; `TerminalPanel.tsx:321`).
- Fact 20. `findShortcut` stops app shortcuts (Ctrl+O, Ctrl+P, Ctrl+K, Ctrl+J) reaching the PTY, so Claude's Ctrl+O viewer does not work in the terminal view either (`XTermView.tsx:137-150`, `lib/shortcuts.ts:22-27`).
- Fact 21. Attention covers `permission_prompt` and `elicitation_dialog` only (`server/chat_api.py:32`, `hook.py:930-935`).
- Fact 22. AskUserQuestion and ExitPlanMode show "Answer in terminal", and the composer locks while attention is set (`ChatView.tsx:37-53`, `:145-154`, `:517-525`, `:657-665`).
- Fact 23. Thinking blocks, `<task-notification>` user lines and system subtypes other than the compact boundary and local command are dropped (`chatlog.py:230-256`, `:223`, `:271`). The transcript reader has no parentUuid chain handling (`chatlog.py:285` and Tail).
- Fact 24. `_decision` never sends `updatedInput`, and `decide` accepts only approve and reject (`hook.py:492-499`, `approvals.py:244-261`). `_approval` returns a bare allow for any tool, AskUserQuestion and ExitPlanMode included, in every session when auto-approve is on or a rule was remembered, and logs an "approved" event that is false for these two tools (`hook.py:513-520`).
- Fact 25. `claudeView` (chat or terminal) is already persisted and defaults to chat (`store.ts:74,123,152,186`).
- Fact 26. Existing PTY tests replace claude with a Python echo program through `launch.claude_args` (`tests/test_server_terms.py`, `ECHO`; also the accounts, toolkit, statusline and terminal tests).
- Fact 27. Docs: AskUserQuestion and ExitPlanMode can be answered from a PermissionRequest hook with `behavior: allow` plus `updatedInput`. For questions, echo `questions` and add `answers` (question text to the chosen label, multi-select joined with commas). Source: code.claude.com/docs/en/hooks.
- Fact 28. Docs: PermissionRequest decisions carry `behavior`, `updatedInput`, `updatedPermissions` (including `setMode` with a destination such as session), `message` and `interrupt`. Same page.
- Fact 29. Docs: notification types include `elicitation_url_dialog`, `elicitation_complete` and `elicitation_response`. No hook fires when a dialog opens or closes or when the mode changes. Same page.
- Fact 30. Docs: Esc interrupts or closes a dialog. Esc Esc clears the draft, or opens rewind on an empty prompt. Shift+Tab (Alt+M on some Windows setups) cycles modes and approves a plan at its prompt. Also Ctrl+R, Ctrl+O, Ctrl+T, Ctrl+B, Ctrl+G, Ctrl+S, Ctrl+L, Ctrl+D; Ctrl+Enter or Ctrl+X Ctrl+S sends the queue; Ctrl+X Ctrl+K stops background agents; Alt+P, Alt+T, Alt+O. Source: code.claude.com/docs/en/interactive-mode.
- Fact 31. Docs: the quick prefixes are `/`, `!`, `@`, `:` and `?`; `#` memory is gone; a command is recognised only at the start of a message; plugin skills are `/plugin:skill`; MCP prompts appear as commands. Sources: /interactive-mode and /commands.

Decisions. The numbers match the plan and PLAN.md.

4.1. Every legacy class name is kept. Restyle in CSS, so tests keep passing and the diff stays small. New `hv-*` classes are added only where a new element appears (glass, pane, rail, sidebar, drawer, switch, status, hex, meter).
4.2. The token bridge goes both ways. Under the three hive themes, the hive tokens are defined and the legacy names alias them. Under Classic (`data-theme` dark or light) and the OpenCode palettes, the hive tokens alias the legacy ones (`--bg-raised: var(--surface)`, `--glass: var(--surface)`, `--blur-glass: 0px`). New CSS uses hive names only. The legacy names staying as aliases is a shortcut.
4.3. Themes (Q1 a). The catalog gets `night`, `dusk` and `contrast` at the top, "hivemind" is renamed Classic, and the 36 OpenCode palettes stay. Night is the default for new installs. A persist `version` with `migrate` maps a saved `themeId: "hivemind"` to `night`. The shade setting (dark, light, system) applies to Classic and OpenCode only and is disabled with a note for hive themes.
4.4. `data-theme` carries the hive id for hive themes. Every `dataset.theme !== "light"` dark test (catalog, XTermView) becomes an `isDarkTheme()` helper that returns false only for `light`. Night, dusk and contrast are all dark.
4.5. Glass is opt-out inside hive themes: `data-glass="off"` on `html` or `--blur-glass: 0px` removes every `backdrop-filter`. Contrast never has glass.
4.6. Hive chat is a section that shows the existing `.panel` in a max layout. TerminalPanel is never remounted when switching sections, so the PTY and chat stream survive (tested in the shell unit).
4.7. `panelMode` keeps `right`, `bottom` and `hidden` for other sections. `max` migrates to view `chat` with `panelMode` `hidden`. New installs default to `hidden`; the MiniComposer covers quick sends.
4.8. `terminal:send` no longer forces the panel to `right`. If the panel is hidden and the current view is not chat, it stays hidden and the toast "Sent to Claude" carries an action "Open chat". The forced switch would fight the new shell.
4.9. The registry's `group` becomes `section` (`chat`, `workspaces`, `tasks`, `dev`, `github`, `settings`). Hive chat holds the new view id `chat`. Workspaces holds home, team and notes. Tasks holds board, review, plans and build. Dev tools holds git (Source control, view id `git`), files, activity, channels, memory and security. GitHub holds github. Settings holds settings.
4.10. Opening a workspace lands on `chat` (it was `team`).
4.11. The per-view Ctrl+number shortcuts stay as they are. There are no Ctrl 1 to 6 section keys: the design's Kbd.md list is a design note, not a contract, and changing keys breaks muscle memory. A palette command per section is added.
4.12. The status bar is removed (Q4 a). Workspace and branch go to the Workspaces sidebar header and the caption strip workspace switch. Sync state goes to the Source control sidebar badge and a PageHeader alert when behind or diverged. Manager model and context k/300k go to the Hive chat header (Meter). Agents working or idle go to a rail badge on Workspaces and the Hive drawer. Autopilot, auto-approve, tools missing, paused, approvals and security become PageHeader `ShellAlerts` chips shown only when not normal, each a symbol plus a word and a button to its view or setting. Remote on or off goes to the Hive chat header button. Live or Offline goes to `LivePill` in the caption strip. The version goes to Settings, Help.
4.13. Caption strip (Q3 a): 36px, a drag region with the workspace switch (Ctrl+O), the search button (Ctrl+K), AccountChip, UpdateButton, LivePill and the window controls. The bell, the panel position toggle and the theme toggle leave the frame and stay in the palette and Settings. The bell's count moves to the rail Tasks badge.
4.14. Toasts move to the bottom right (24px from the right, 96px from the bottom), keep the stack of up to 5, and keep actions and the symbol plus word per kind.
4.15. Workspace tiles keep their identity colour from `AGENT_COLORS`. Agent hexes take their fill from status (the honey ring is reserved for the user, so working uses `--info`), with the agent colour as a 6px dot.
4.16. Icons: the 18 Hive glass icons replace their lucide equivalents in the rail, sidebar and caption strip only. Lucide stays elsewhere with one rule, `svg.lucide { stroke-width: 1.8 }`. No new dependency.
4.17. No feature flag (Q11 a). The look is gated by theme. Foundation and primitives restyle legacy classes through aliases, so Classic users see small changes only. The shell lands in one unit and is visible in every theme. The default flips to night in the last unit.
4.18. Uppercase section titles become sentence case (the design's content rule). Five CSS files change `text-transform: uppercase` to none; labels in code are already sentence case.
4.19. Design B stays. The chat keeps reading the transcript of the PTY that runs the real `claude` and keeps typing into that PTY. Parity comes from three additions on top: forwarding keys, reading Claude's screen from the xterm buffer the app already holds, and answering questions and plans through the hook queue the app already has. Hivemind still never calls Claude or an API, and `claude -p` stays banned.
4.20. The terminal is parked, not hidden. Under the chat, XTermView gets `visibility:hidden` and stays laid out at the panel size on the same PTY socket. Output is parsed as it arrives, nothing is dropped, and switching to Terminal is instant with no reconnect or replay. `display:none` stays only for terminals that are not the manager's.
4.21. Dock fallback. When Claude shows anything the chat cannot render, the parked xterm becomes visible over the bottom of the chat (`clip-path: inset(<top>px 0 0 0)`), takes focus, and every key goes to Claude as in the terminal. There is no PTY resize, so Claude does not redraw. A banner above it reads "Claude is asking in the terminal" with "Back to chat" and "Open full terminal". The composer area is `inert` while docked. The dock is the guaranteed path for every TUI picker and dialog, including ones that do not exist yet.
4.22. Dock triggers, all event-driven (no timer polls): (1) the screen reader reads `dialog`; (2) the hook state has attention (`permission_prompt` while Claude shows its own prompt, `elicitation_dialog`, `elicitation_url_dialog`); (3) the composer sent a command whose catalog entry has `opens: "dialog"`; (4) the composer forwarded a key that opens a picker (Esc Esc on an empty prompt, Ctrl+R, Alt+P, Ctrl+O through Details); (5) a running AskUserQuestion or ExitPlanMode tool row has no question or plan card for 1 second (the hook passed, timed out or had no UI); (6) the user clicks "Show terminal here" or runs the palette command. Triggers 3 and 4 start a 1.5 second grace in which the dock cannot close, because Claude has not drawn the dialog yet. Close rule: reads fire only when xterm parses output and `onScreen` fires only on change, so after one redraw there is no second read. The dock closes when the latest read is `prompt` or `busy` and has stayed unchanged for 300ms after the grace: each read resets one trailing 300ms timeout, and the timeout closes the dock if that read is still `prompt` or `busy`. "Back to chat" also closes it. An `unknown` or `dialog` read never closes it. If Claude changes its screen text, the dock fails open (the user sees the terminal) rather than shut, and the send gate (4.31) keeps the composer from typing into it. Timers (each is started by an event, none repeats): the 100ms screen throttle, the 300ms close timeout, the 1.5 second grace, the 1 second interactive-tool trigger, the 800ms Esc Esc window, the 100ms gap between two Esc writes and the 1.5 second Ctrl+X chord. The 1 second busy timer in ChatView already exists and runs only while busy.
4.23. Screen reader. A pure function `readScreen(rows, alt)` in `lib/screen.ts` classifies the bottom page of `term.buffer.active`. It runs on xterm `onWriteParsed`, throttled to one trailing run per 100ms, so it costs nothing while Claude is quiet. Hints count only on the footer and status rows around Claude's input box, so reply text or tool output that quotes a hint does not trigger the dock. The hint table `SCREEN_HINTS` holds strings from the user's captures and the package check, recorded here with the Claude Code version. Rules (xterm 6.0.0, which has `onWriteParsed`, `buffer.active.type` and `translateToString(trimRight)`): rows come from `buffer.active` starting at `baseY` (the live bottom page), never from `viewportY`; the input box is found by its border rows; mode and prompt hints count only on the footer rows under the box and busy hints only on the status rows directly above it; `prompt` needs the box plus a prompt or mode footer, `busy` needs the box plus a busy hint, `dialog` needs no box in the bottom page and a dialog hint in the bottom rows, everything else is `unknown`; `input` is the box's text without the prompt marker; `dialogTop` is the first row of the dialog region on a `dialog` read, else null, and with `dialogTop` null the dock top is 0 on the alternate buffer and 60 percent of the panel height otherwise; cell height is the `.xterm-screen` height divided by `term.rows`; the hint strings and border shapes come from the user's captures (section 12 step 18 of the plan), not only from the package grep. The latest `ScreenState` lives in a zustand store `useScreen`, read only by LiveStatus, ModeChip, the send gate and the dock logic, so a spinner redraw never re-renders the message list.
4.24. Keys. The composer forwards Claude's keys from one table (`lib/ptyKeys.ts`) through the existing input route with `submit: false`. Keys Hivemind owns (Ctrl+K, Ctrl+P, Ctrl+O, Ctrl+J, Ctrl+`) stay with Hivemind (Q15). Every forwarded key has a palette command and, where it changes state the user can see, a button (mode chip, Details, Stop, Show terminal here).
4.25. Esc order in the composer: close an open picker; else leave history browsing; else, while Claude is busy, send `\x1b`; else a second Esc within 800ms clears a non-empty draft into history (as Claude does) or, on an empty draft, calls `sendRewind` and docks for the rewind menu. "Busy" means the latest screen read is `busy`; the hook's `busy` flag is used only when the read is `unknown`, because the flag can be stale (it clears on Stop, `hook.py:921-928`). The rewind branch runs only when the read is `prompt` with an empty `input`, and the two Esc presses go as two writes 100ms apart, so Claude does not read them as Meta+Esc.
4.26. Superseded by task 21. Questions and plans are answered natively through PermissionRequest (Q12). For AskUserQuestion and ExitPlanMode in the manager session only, the hook queues a `question` or `plan` entry and waits on the existing approvals queue. A chat card answers it. "Answer in terminal" or a timeout prints nothing, so Claude shows its own dialog and the chat docks. A question answered with no answers is a pass, never a bare allow. Today `_approval` returns a bare allow for any tool, these two included, when auto-approve is on or a rule was remembered, and logs a false "approved" event (fact 24). That is a bug found by this task. From the parity unit both tools skip auto-approve and remembered rules in every session; outside the manager's chat session the hook prints nothing and Claude shows its own dialog. The hook re-validates the decided file before it builds any output, because in a trusted workspace (mod mode) agents can write the approvals folder that `policy.py:44` otherwise locks.
4.27. Commands come from one catalog with `opens: "dialog" | "output" | "turn"` and aliases, built from the official list. The picker lists plugin commands and skills from installed plugins. MCP prompts run when typed but are not listed.
4.28. The transcript reader follows the active parentUuid chain. A rewind or fork sends `reset` with the active chain, so the chat never shows turns Claude has dropped. Background task notices and recap or away summaries become notices.
4.29. Smoothness is measured (targets T1 to T10, PLAN.md "Chat parity (task 19)"): typing never re-renders messages, the pending bubble shows before the request returns, live status and the dock follow the screen within 150ms, a transcript line reaches the client within 400ms, and long chats stay within frame budgets.
4.30. Parity is guarded by tests. `tests/fixtures/parity.json` lists P01 to P85 with their state. The pytest meta test fails if a `covered` row has no test with its id in the layers the row names, Python or vitest. Rows may be `planned` until the final unit, which asserts none is left.
4.31. Send gate. A paste plus `\r` (`terms.py:208-209`, `lib/chat.ts:188-196`) typed into an open Claude dialog would confirm its highlighted option. So ChatView sends a message, a command or a forwarded key (except Esc and the keys that open a picker) only when the latest screen read is `prompt` with an empty `input`, or `busy` (Claude queues it). On `dialog` or `unknown`, or `prompt` with leftover `input`, it docks with reason `screen`, keeps the draft and shows "Send anyway" in the banner, which sends once without the gate. While `useScreen` is null (a new manager, or after a reset) sending waits until the first output has been parsed, so a startup dialog such as the trust-folder prompt is read first. The palette "Claude: rewind" follows the gate and also needs the 4.25 condition. "Back to chat" with leftover `input` (after a rewind, a Ctrl+R pick or typing in the dock): on a `prompt` read that still shows the same `input`, the text moves into the composer and Claude's box is cleared with two Esc writes 100ms apart; on a `busy` read the text is copied into the composer, Claude's box is left alone (an Esc would interrupt the turn), and the banner notes "Claude's input still has this text".
4.32. The manager panel is never `display:none`. Today `Workbench.tsx:131` sets the `.panel` wrapper to `display:none` when the panel is hidden (the new default), and XTermView drops writes until its first fit (`XTermView.tsx:171`, `:198-201`) and reconnects for a replay (`:184-195`). From the shell unit, a hidden wrapper is `visibility:hidden; position:absolute` at the chat section's size and nothing remounts. The manager xterm is still `display:none` in chat view until the parked-terminal unit; from then it fits once and never drops output. ChatView stays mounted while the Terminal view shows (today `TerminalPanel.tsx:327` mounts it only in chat view, so leaving chat closes the chat socket and returning sends a reset); it gets `visible={false}` and CSS hiding.
4.33. Nothing forces the panel open. `TerminalPanel.tsx:103` (`newShell`), `:154` (`terminal:focus`, Ctrl+` from `shortcuts.ts:27`), `:164` (`terminal:view`) and `:175` (`terminal:attach`) set `panelMode` to `right` when hidden today; in the new shell each switches to the Hive chat section (`view: "chat"`) and keeps `panelMode`. `:182` is the `terminal:send` handler and follows 4.8.
4.34. Store versions. The store has no version today (`store.ts:171`). The shell unit adds `version: 1` (panel max to chat). The final unit adds `version: 2` (`themeId` hivemind to night). `migrate(state, from)` chains: `from < 1` runs the first step, `from < 2` the second, and a stored version above the code's returns the state unchanged, so zustand keeps `drafts`, `promptHistory` and every other persisted field. Pre-paint (`main.tsx:11`) and `applyCachedTheme` (`lib/themes/catalog.ts:174`) read the raw saved state before migration, so from version 2 both map `hivemind` to `night` themselves, which stops a Classic flash on the first start after the update.

Questions and answers.

- Q0. Commit task 18 before wave 1: (a) yes. Done, commit 00e53cf. Recommended pick, answered by the user, who picked all recommended options.
- Q1. Themes: (a) Night is the default, Dusk and Contrast are added, Classic and the 36 OpenCode palettes stay flat with no glass, saved "hivemind" moves to Night in the last unit. Recommended pick.
- Q2. Information architecture: (a) the full Hive glass shell with six sections and Hive chat as a section. Recommended pick.
- Q3. Window frame: (a) a 36px caption strip. Recommended pick.
- Q4. Status bar: (a) remove it, relocate its items, warnings as header alert chips only when not normal. Recommended pick.
- Q5. Code blocks in chat: (a) keep highlight.js and restyle. Recommended pick.
- Q6. New composer controls from the design (mode, model, effort, options, context ring): (a) out of scope, follow-up task. Recommended pick. Parity does not change it: `/model`, `/effort`, Alt+P and Shift+Tab work from the chat through keys and the dock, and the read-only mode chip comes with parity because the terminal shows the mode. Model and effort pickers, options and the context ring stay in the follow-up.
- Q7. Fonts: (a) vendor IBM Plex woff2 files (about 200 KB, OFL). Recommended pick, and the user approved the font download.
- Q8. Approval copy: (a) "Allow?" with "Yes", "Yes, don't ask again" and "No, find another way"; the Y and N keys stay. Recommended pick.
- Q9. How UI checks run while `hm serve` refuses to start inside Claude Code: (a) a fixture preview page in Vite dev for Playwright, plus the user's check in the installed app after waves 3, 4, 7 and 9 (6b added by the chat parity amendment). Recommended pick.
- Q10. Settings extras: (a) blur slider, Reduce motion and Glass off; no accent picker, because honey is the user's. Recommended pick.
- Q11. Gating: (a) no feature flag; the look is gated by theme, the shell lands in one unit and the default flips in the last wave. Recommended pick.
- Q12. Questions and plans (AskUserQuestion, ExitPlanMode) in chat: (a) native cards answered through the PermissionRequest hook, with "Answer in terminal" and the dock as the fallback. Recommended pick assumed, waiting for the user. The option (b), dock only, would drop the question and plan card units and add no hook change.
- Q13. Live preview of the reply while Claude writes: (a) show the in-progress rows from Claude's screen, dim, replaced when the transcript line lands. Recommended pick assumed, waiting for the user. Without it a long reply appears all at once in chat but line by line in the terminal. The option (b) shows only the live status rows.
- Q14. Shift+Tab in the composer: (a) cycles Claude's permission mode as in the terminal, with the mode chip as the click path. Recommended pick assumed, waiting for the user. The option (b), Alt+M only, keeps Shift+Tab moving focus backwards out of the composer.
- Q15. Ctrl+O, used by Hivemind for the workspace switch and by Claude for its transcript viewer: (a) Hivemind keeps Ctrl+O, and Claude's viewer opens from the chat's Details button and the palette (docked full height). Recommended pick assumed, waiting for the user. The option (b) sends Ctrl+O to Claude while the chat or terminal has focus.

FYI. Task 17 phase 4 stays paused. K1 is back end only (`statusline.py`, `terms.py`, `app_api.py`) and can run any time. K2 touches `store.ts`, `SettingsView.tsx`, `lib/update.ts` and `update.test.tsx`, so it runs after the Settings unit so its keepClaude row uses Switch.

Delivery waves.

| Wave | Units |
|---|---|
| 0 | P0 (these docs) |
| 1 | F1 tokens and themes, F3 icons, X1 preview harness, CP1 fake Claude and parity ledger, CP2 command catalog, CP3 transcript parity |
| 2 | F2 fonts, F4 base classes and glass rules, CP4 questions and plans from Hivemind |
| 3 | S1 shell |
| 4 | S2 PageHeader and alerts, P1 overlays, P2 controls |
| 5 | V1 Workspaces, V2a Board, V2b Review, V2c Build, V5 Settings, CP5 parked terminal, screen reader and dock |
| 6 | V3a Source control, V3b Files, V3c Activity and the rest, V4 GitHub, CP6 composer keys |
| 6b | CP7 live status, CP8 question and plan cards, CP9 default view and palette commands |
| 7 | C1 terminal frame, C2 chat messages, C4 Hive drawer |
| 8 | C3 composer, pickers, approvals, chat list |
| 9 | D1 docs, default flip, final pass |

The back end parity units (CP1 to CP3) go in wave 1 because they touch only Python, tests and fixtures, and the fake Claude lets the shell unit's "PTY survives a section switch" test run against something that behaves like Claude. CP4 follows in wave 2 because it edits `hook.py` after CP3. CP5 waits for wave 5 because it rewrites the TerminalPanel body that the shell units reshape. CP6 needs CP5's screen state. CP7 to CP9 need CP5 or CP6 and touch disjoint files. All parity lands before the chat restyle (C1 to C3), so the restyle styles the final markup once and the parity tests guard it. Each unit commits on its own with a Conventional Commits message, and only when the user asks.

Performance budgets.

- Blur is used only on the caption strip, rail, sidebar, drawer, composer, menus, modals and toasts. At most 6 blurred elements in any view (a test counts them). Default blur 24px; the slider runs 0 to 40px.
- Two orbs, CSS transform animation only, 40 seconds or slower, paused when hidden, removed under reduced motion and contrast. No `will-change` on large layers except the orbs.
- Scrolling the heaviest list for 3 seconds gives a p95 frame time of at most 20ms in Night with glass on. With 1,000 chat items the same limit applies (T7).
- By hand: idle GPU and CPU in Night within about 3 percentage points of Classic. If not, the default blur drops to 16px and this file records it.
- Chat smoothness targets T1 to T10 were in PLAN.md under "Chat parity (task 19)". Superseded by task 21.

### Screen hint check (CP1 step 0)

Superseded by task 21.

Checked 2026-11-21 against Claude Code 2.1.330 (the newest of `~/.local/share/claude/versions`, same size as `~/.local/bin/claude.exe`), with `grep -a` only; `claude` was never run. Hits (the string occurs in the binary): "esc to interrupt" (6), "? for shortcuts" (8), "accept edits on" (2, the label of the mode footer), "plan mode on" (7, label), "auto mode on" (4, label), "Enter to confirm" (3, inside other dialogs such as "Space to toggle, Enter to confirm"), "Esc to cancel" (10), "ctrl+o to" (2, "ctrl+o to expand"), "Do you want to proceed?" (7), "Would you like to proceed?" (2). Misses: "bypass permissions on" (0; only "bypass permissions" inside other sentences and the title-cased "Bypass Permissions" occur, so the bypass footer text is unconfirmed) and "Esc to exit" (0). Only hits go into `SCREEN_HINTS`. The `mode-bypass` fixture keeps the plan's text and stays synthetic. A grep shows where a string exists, not which screen row draws it, and the box border shape (rounded box with `>` in the fixtures) is not confirmed either; CP5 replaces the fixtures with the user's captures (section 12, step 18).

Esc Esc: the interactive-mode page (fetched 2026-11-21) says double `Esc` clears a non-empty prompt and saves the draft to history, and on an empty prompt opens the rewind menu. So clearing Claude's input box is two Esc writes, as 4.31 assumes. The same page says Ctrl+X Ctrl+K needs a second press within 3 seconds to confirm, which the 1.5 second chord window in CP6 does not cover.

ConPTY (Windows 10 19045, pywinpty) with the CP1 fake: raw escape sequences arrive intact with `ENABLE_VIRTUAL_TERMINAL_INPUT` on. Bracketed paste markers (`\x1b[200~` and `\x1b[201~`) arrive as written, so a paste plus `\r` is one token. Two Esc writes sent in quick succession can arrive as one `\x1b\x1b` read; with 150ms between them they arrive as two tokens. A 50,000 character paste arrives whole.

### Command catalog (CP2)

Superseded by task 21.

Fetched code.claude.com/docs/en/commands on 2026-11-21 and compared it with the old 32-entry `BUILTIN`. Differences: new entries for every docs command (bundled skills such as `/batch`, `/simplify` and `/verify` included, as `turn`); `/loops` was in the old list but is not in the docs, so it is gone (the docs name is `/loop`, alias `/proactive`). Removed docs rows (`/pr-comments`, `/ultraplan`, `/vim`) are not listed. Aliases come from the docs text: `/clear` reset and new, `/resume` continue, `/rewind` checkpoint and undo, `/config` settings, `/permissions` allowed-tools, `/usage` cost and stats, `/tasks` bashes, `/remote-control` rc, `/schedule` routines, `/mobile` ios and android, `/code-review` review, `/exit` quit, `/background` bg, `/bug` share, `/desktop` app, `/doctor` checkup, `/list-agents` peers, `/loop` proactive, `/restart` update, `/teleport` tp. `/cost`, `/stats` and `/settings` are aliases, not entries. `/ultrareview` stays its own entry (the docs call it an alias of `/code-review ultra`). `opens: dialog` follows the 5.7 list; `opens: turn` is for bundled skills, `/init`, `/security-review`, `/goal`, `/loop`, `/doctor`, `/code-review` and plugin, user and project entries; everything else is `output`. `/compact` and `/plan` are `output` although they can start work, because the static field cannot depend on arguments. `installed_plugins.json` (version 2) maps `name@marketplace` to a list of installs with `installPath`; the plugin name is the part before `@`. Plugin entries are listed whether or not the plugin is enabled (see shortcuts).

### Transcript parity (CP3)

Superseded by task 21.

Read-only check on 2026-11-21 of the 40 newest transcripts under `~/.claude/projects` (Claude Code 2.1.330), parsed with a throwaway script outside the repo. Confirmed shapes: every line type `user`, `assistant`, `system` and `attachment` carries `uuid` and `parentUuid`. A compact boundary is `{type: system, subtype: compact_boundary, parentUuid: null, logicalParentUuid: <last uuid before the compaction>, content: "Conversation compacted"}` with a `compactMetadata` object. A `<task-notification>` is a `user` line whose `message.content` is a string `<task-notification>` with `<task-id>`, `<tool-use-id>`, `<output-file>`, `<status>` and `<summary>` children, `origin.kind: "task-notification"` and `promptSource: "system"`. The recap subtype in real transcripts is `system` / `away_summary` with a plain `content` string that ends in "(turn off recaps in /config)"; `recap` is also accepted because the docs use that name, and no line of that subtype was seen. TodoWrite input is `{todos: [{content, status, activeForm}]}`. Thinking blocks are `{type: thinking, thinking: "", signature}`.

Not found: a fork marker in the first line of a forked transcript (no `forkedFrom` or similar key in any first line), so forks reset with reason `session`. The `fork` reason is in the contract and nothing sends it yet.

Rewind rule, a deviation from the plan's literal wording. The plan says a conversational line whose parent is not the previous conversational line is a rewind. Real transcripts break that: 2,313 of 16,727 chain lines have a known parent that is not the previous line, because attachments and `turn_duration` lines sit between turns and parallel tool calls give each result its own assistant parent. So the reader keeps every uuid-bearing non-sidechain line (user, assistant, system, attachment, meta ones included) in file order, and treats a line as a rewind only when it is a typed user prompt (`promptSource` typed, queued or suggestion_accepted) whose parent is a live line other than the last one. Across the 80 newest transcripts, 738 user lines that were neither tool results nor meta had a known parent: 733 had the last line as parent and 5 did not. In 4 of those 5 the last line was an attachment, 2 to 4 lines after the parent; none was confirmed as a real rewind. A prompt whose cut-off lines held no visible item is therefore not reported as a rewind. Lines after the parent leave the chain, and their items (and tool items they own) are dropped, including a late tool result for a dropped tool. A compact boundary uses `logicalParentUuid` as its parent when `parentUuid` is null.

A typed prompt whose parent was never seen (older than the window) marks the reader as rewound with a `lost` parent. The Feed then re-reads the window with doubled sizes (4, 8, 16, 32 and at most 50 MB) until the parent is in range, so the reset holds the turns before it plus the new line. If it is not found within the cap or the file, the reset is the plain 4 MB window. `earlier` pages (`read_before`) do not know about dropped lines, so a dead branch older than the window can still show when scrolling up.

A rewind counts as one only when the cut-off lines include a typed user prompt, so a cut that holds only a `promptSource: system` task notification drops its items without a reset. The reader remembers the parent of the last rewind and pages the window for it (4, 8, 16, 32 and 50 MB) even when that parent was live in the chain but lies more than 4 MB back, so the abandoned turns do not come back. The slash catalog always keeps every built-in and caps the other entries at 500 minus the built-ins. A plugin `installPath` that is relative or starts with `\\` or `//` is skipped before it is resolved, because a UNC path would open an SMB connection.

Icons default to size 16 (Icons.md says 16 for toolbars), not the 18 in the plan.

`reset` messages carry `reason`: `rewind` after a chain rebuild, `session` for everything else (new session id, lost or truncated transcript, a failed `read_new`). A task notice carries the `<summary>` text, or the `<status>` text when there is no summary, and nothing when it has neither. Notices with `tag` are cut to 499 characters plus an ellipsis when longer than 500.

### Design deviations (F4, Amendment 4)

- Design deviation: `--line-control` is `rgba(255,255,255,0.34)` on night and `rgba(255,255,255,0.33)` on dusk. The design gives 0.12 and 0.16, which measure 1.34 and 1.64 against `--bg`, under the 3:1 needed for control borders. `TWEAKS` in `hivetokens.test.ts` holds both values, so the copy test still passes when everything else matches `tokens.json`. Section 12 item 19 checks it by eye.
- Theme labels are "Night", "Dusk" and "Contrast", not the `tokens.json` names "Honey night", "Honey dusk" and "High contrast". The short names fit the 40-entry picker and the palette's "Theme: ..." commands. The ids match.
- Classic and OpenCode get a value for every other hive token in the `:root, [data-theme="dark"], [data-theme="light"]` block of `tokens.css` (`--merged` in the dark and light blocks), so `var()` on any hive token is valid under every theme. `--honey`, `--honey-soft` and `--honey-faint` are not aliased under Classic: `--honey: var(--accent)` would loop with `--accent: var(--honey)`. New rules that need the theme's accent use `--accent` or the honey tints, never bare `--honey` for text or outlines. Under hive themes, eight legacy names (`--surface-3`, `--active`, `--focus`, `--danger-soft`, `--success-soft`, `--warning-soft`, `--info-soft`, `--hex-stroke`) alias hive tokens. `hivetokens.test.ts` resolves every token in six contexts (Classic dark and light, night, dusk, contrast, an OpenCode palette) and fails on an undefined name or a chain longer than 10 hops.
- Shade commands under hive themes (V5 step 6): `theme.dark`, `theme.light` and `theme.system` keep their ids and are titled "Shade: dark", "Shade: light" and "Shade: follow system". Under a hive theme they save the shade and show the toast "Shade saved. It applies to Classic and OpenCode themes; Night, Dusk and Contrast set their own."
- F4 added `.hv-glass-strong` and `.hv-pane`, which the design package does not define. `.hv-glass-strong` is `.hv-glass` with `--glass-solid` as the fill (modals). `.hv-pane` is the no-blur fill for cards, rows and tiles (`--bg-raised`, `--line`, `--radius-lg`, shared with `.card`). `.hv-approval.is-card` and `.hv-bubble` lost their `backdrop-filter`, so blur lives only in `.hv-glass` and `.hv-glass-strong`, through the `--glass-filter` token (`none` under Classic, OpenCode and Contrast). The modal scrim uses `--scrim-filter` (`blur(2px)`); `Modal.css` drops it when glass is off or the system asks for reduced transparency. The unit that adds the blur slider must write `--glass-filter: none` at 0 or set `data-glass="off"`.

### Questions and plans (CP4, fix round)

Superseded by task 21.

- CP4 residual risk. Agents cannot write decided files through literal paths. A same-user process that runs arbitrary code (for example a `node -e` command that builds the approvals path from split strings) can write them, in both normal and mod mode. This corrects the wording of plan 4.26, which said mod mode opens the folder. The same gap already exists for tool approvals. The real fix is Claude Code's OS sandbox with a filesystem `denyWrite` on `~/.hivemind/approvals`, where the sandbox is supported (macOS, Linux, WSL) and not on native Windows. `tests/test_policy_control_lock.py` pins the gap as a strict xfail, so closing it without updating this entry fails the suite.
- CP4 deviations. The hook shows a question card only when there are at most 4 questions (`MAX_QUESTIONS`), every question text is 500 characters or fewer (`TEXT_CAP`) and no two question texts are the same. Otherwise it prints nothing, queues nothing and Claude's own dialog shows; no truncated-key mapping exists. `checked()` requires the answer keys to equal the full set of asked question texts, not a subset. A decided file over 64 KB (`DECIDED_FILE_MAX`) counts as a pass, like `AUTO_FILE_MAX`. When two windows answer one id, the loser gets 409 "Already answered in another window." (`decide()` returns None when the decided file exists). Approving a question with no answers gets 422 "Answer each question, or choose Answer in terminal." Plan cards always send a mode, `default` when none was chosen. Pending entries carry a `summary`: the first question text for a question, the first non-empty plan line for a plan, each cut to 300 characters.

### Fonts and base classes (F2, F4, fix round)

- F2. The five Plex woff2 files are Latin1 subsets and add about 102 KB to the build. Box-drawing characters in chat code blocks fall back to the next mono font. Follow-up: a Plex Mono split file for U+2500-U+257F with its own `unicode-range`.
- F4. The `.badge` restyle is deferred to P2.

### Shell, overlays and controls (S1, P1, P2)

- S1. `src/hivemind/desktop.py` lists `chat` in `VIEWS`, so `test_desktop_launcher` keeps the Python list in step with `ViewId`. The shell media queries are prefixed with `.shell-body` so stylesheet order does not matter. Each section's palette command carries its first view's shortcut keys, and the per-view command is skipped when the titles match. `Boot.css` gets `isolation: isolate` for the Backdrop. A stored state with no version field loads unchanged (zustand calls `migrate` only for numeric versions; the old app always wrote 0). `setPanelMode("max")` opens the chat view and keeps the panel position. `terminal:chats` opens the past chats dialog only when the chat is showing, so a refused leave-guard prompt never opens it inside the parked panel.
- P1. The approval title has no tool line; `ApprovalDetails` already shows it first. The modal tone is a chip (icon plus word) in place of the coloured top border. The palette backdrop is half of `--shade`, so Contrast stays undimmed. Classic and OpenCode overlays get `box-shadow: var(--shadow)` because `--shadow-glass` is `none` there. The `.menu-pop` helper rules stay in `Shell.css` until it is next cleaned up.
- Glass budget. The limit of 6 blurred elements (section 9) counts steady-state chrome. Short-lived overlays (toasts, modals, the palette, menus, the tooltip) can push the count above 6 while they are open.
- P2. `STATUS_SYMBOL` lives in `lib/status.ts`; a re-export from `format.ts` would be a circular import. Optional props were added: Switch `description` and `disabled`, Segmented `label`, Meter `text` and `tone`, Status `kind`. The BeeAvatar ring is always full and carries the status word in its accessible name; the manager logo tile is not built. `Hex` defaults to the idle tone.
- S2. The status bar is gone. Its items moved: workspace name and Live to the caption strip; branch and sync badge to the Workspaces sidebar header (built in S2, not V2); model and context meter to the chat header, shown whenever the Claude panel shows; agents to the rail; Autopilot (on, waiting, stopped), auto-approve, missing tools, paused, approvals, security and behind or diverged to the `ShellAlerts` chips in `PageHeader`; version to Settings, Help. The rail's working count covers running subagents only, not the manager. The plan paths for the scm views are `views/GitView.tsx` and `views/FilesView.tsx`. V1 adds `ShellAlerts` to Home, which has no `PageHeader`. A failed manager start on a MiniComposer send shows the toast "Couldn't send to Claude"; the draft is already cleared by then.

### Shortcuts

- shortcut: legacy token names stay as aliases of hive tokens, so call sites still use them; rename at the call sites when a view is next touched for other reasons.
- shortcut: lucide icons stay outside the rail, sidebar and caption strip; swap them when the design package adds more icons.
- shortcut: Classic and the OpenCode palettes get no glass; add it if users ask.
- shortcut: the MiniComposer sits in flow, not floating over content; build the floating version if the design review asks for it.
- shortcut: the MiniComposer's "Claude is answering" lock is set by ChatView, so with Claude in Terminal view the MiniComposer never locks; set it from the server's busy state if users send over a running dialog.
- shortcut: `prefers-reduced-transparency` is honoured in CSS but unverified on WebView2; check it when WebView2 supports it.
- shortcut: the preview harness fakes the API from test fixtures and can drift from the server; generate the fixtures from the server models if it does.
- shortcut: the click-path test covers shortcuts only, not every action; build a full desktop mouse audit if keyboard-only actions appear.
- shortcut: contrast checks run on token values, not on rendered pixels over the backdrop; sample pixels with Playwright if a theme looks wrong.
- shortcut: `PanelMode` keeps `"max"` for one release so old saved state parses; drop it in the next release.
- shortcut: the Hive drawer shows status and last activity only, no progress, because there is no data; add progress when the server reports it.
- shortcut: screen hints are strings from one Claude Code version; refresh `SCREEN_HINTS` and the fixtures when a Claude update makes the dock stay open on `unknown` (the dock fails open, so nothing is lost meanwhile).
- shortcut: the parked xterm keeps rendering under the chat; pause the WebGL renderer while parked if the idle GPU check shows a cost.
- shortcut: MCP prompts run when typed but are not listed in the slash picker; list them when the server can do that without starting Claude.
- shortcut: accepted differences from the terminal are Ctrl+G (the composer is the editor), readline keys, vim mode, `?` help (Hivemind's Ctrl+/ help instead), image paste as `@path` instead of an `[Image #N]` chip, emoji shortcodes, prompt suggestions and thinking content (the transcript holds none); close any of them if the user asks.
- shortcut: the picker lists every installed plugin, including disabled ones, because `~/.claude/settings.json` is not read (it can hold secrets); add a server-side reader that parses only `enabledPlugins`.
- shortcut: a queued message cannot be taken back with Up as in the terminal, and Esc interrupts instead; read Claude's input box from the screen to support it.
- shortcut: the live preview is the screen rows above the status, not a token stream; none is planned, because task 16 deferred token streaming.
- shortcut: the first `read_window` runs with `watch=False`, so if a rewind's parent sits just before the window start, the abandoned lines inside the window still show, and `read_before` does not know about dropped lines either; start the chain from the window's first uuid-bearing line or page once more if that shows up.
- shortcut: `Chain.order` and `Chain.owner` grow for the life of a Feed (one uuid per transcript line); rebuild the chain on a reset or trim them when a very long session shows memory use.

### By-hand checks

Nothing below has run yet. After waves 3, 4, 6b, 7 and 9, in the installed app on Windows 10, through the update button.

1. Open a workspace. It lands on Hive chat. Start the manager, switch to Board and back; the terminal and chat are still running.
2. Switch themes Night, Dusk, Contrast, Classic and an OpenCode palette. There is no flash of the wrong theme on restart.
3. Glass off and Reduce motion in Settings: the window looks flat and nothing moves.
4. Resize to the minimum (900 by 560). The sidebar collapses and nothing overlaps.
5. Drag the window by the caption strip, maximise by double-click, and use the window controls.
6. Trigger an approval and answer it with Y and with the buttons.
7. Send from the MiniComposer on Board. The toast "Sent to Claude" has "Open chat".
8. Idle GPU and CPU check against the performance budget.
9. Fonts render as Plex.
10. With the real Claude and the chat view throughout: type `/model`. The picker docks in the chat, arrows and Enter pick, the dock closes and the model changed. Same for `/resume`, `/config`, `/status` and `/help`.
11. Send a prompt, then press Esc while Claude works: it stops. Press Esc twice on an empty composer: the rewind menu docks, pick a turn, and the chat drops the later turns.
12. Shift+Tab: the mode chip goes Manual, Accept edits, Plan and back, and the terminal shows the same mode.
13. Ask Claude to ask a question with options, then to plan something. Answer both from the cards and Claude goes on with the choices. Do it again and click "Answer in terminal": Claude's own dialog docks.
14. Ctrl+T, Ctrl+B, Alt+P, Alt+T, Ctrl+R and the Details button each do what they do in the terminal.
15. Toggle Chat and Terminal ten times during a long reply. Nothing is lost or repeated and there is no reload flash.
16. Settings "Claude opens in" Terminal, then restart the app: it opens in Terminal.
17. While a dialog shows, run the palette command "Claude: copy screen" and paste the text to the manager, who adds it as a screen fixture if it differs from ours.
18. After wave 3 and before the parked-terminal unit starts (the copy command does not exist yet): in the Terminal view with the real Claude, select the whole screen and copy it (Ctrl+C with a selection) for each of the idle prompt, Claude working, each permission mode (Shift+Tab through them), `/model`, `/resume`, a tool permission prompt, and the rewind menu (Esc twice on an empty prompt). Paste each to the manager, who saves them as `desktop/src/test/fixtures/screens/*.txt` with the Claude Code version. `readScreen` is coded from these.

## 2026-11-22 Continue after a usage limit (task 20)

Task 20 makes the manager chat continue by itself after a claude.ai usage limit resets. A turn that stops on a limit fires the `StopFailure` hook, the hook records it in the chat state, and the server types one continue message into the manager terminal once the limit has reset and Claude is idle. The contracts are in PLAN.md under "Continue after a usage limit (task 20)" and "Chat view (task 16)" 6.1; the plan is `.hivemind/plans/0020-continue-the-manager-chat-automatically.md`.

Verified facts (2026-11-22).

Claude Code 2.1.330 (`~/.local/bin/claude.exe`, the newest version in this repo's usage files), read with `grep -a -o` and never run.

- F1. `StopFailure` input is `{..., hook_event_name: "StopFailure", error, error_details, last_assistant_message}`. `error` defaults to `"unknown"`. `last_assistant_message` is the text of the error message shown in the chat. The description string is "Fires instead of Stop when an API error (rate limit, auth failure, etc.) ended the turn. Fire-and-forget", so hook output is ignored.
- F2. The `error` values are `authentication_failed`, `oauth_org_not_allowed`, `account_on_hold`, `verification_required`, `billing_error`, `rate_limit`, `overloaded`, `invalid_request`, `model_not_found`, `server_error`, `unknown`, `max_output_tokens` and `cloud_credential_error`.
- F3. A subscription usage limit ends the turn with `error: "rate_limit"` and text built as "You've hit your session limit · resets <time>", "You've hit your <window> limit · resets <time>" (the weekly one reads "weekly"), "You've hit your limit · resets <time>" or "Usage limit reached". The same `rate_limit` value also covers "Request rejected (429) · this may be a temporary capacity issue.", "Usage credits required for 1M context", model blocks and "You've hit your monthly spend limit ...". The error value alone is therefore not enough; the text decides.
- F4. The reset time in the text is human ("resets 3pm (Europe/London)", "resets Mon 9am"). Hivemind does not parse it, because Windows Python has no IANA time zone data without the `tzdata` package.
- F5. Claude Code has the setting `autoContinueAtUsageLimit`: "When a claude.ai usage limit stops your session, wait for the limit to reset and continue the task automatically. When off, the limit dialog offers the wait as a choice instead." It defaults to on when absent (`Cnr()??!0`), is shown in `/config` only when it comes from user settings, and is gated by the feature flags `tengu_marble_heron` (`enabled`, `autoArm`) and the kill switch `tengu_linked_clover`, and by billing that is not usage based.
- F6. The native wait ends when the process ends: "Automatic continue cancelled · Claude Code exited during the wait, so the task will not resume on its own when the usage limit resets". On the next start it prints "Automatic continue cancelled · Claude Code relaunched during the wait, so the task will not resume on its own when the usage limit resets (send a prompt then to continue)".
- F7. Native strings while it waits: "Usage limit reached · set to continue automatically {when}", "Continuing automatically {when} · Esc to cancel" and "Usage limit reset · Continuing automatically". Its own continue prompt contains "Continue the task you were working on when the limit was reached; do not repeat work that is already complete."
- F8. A `/rate-limit-options` menu exists (wait, upgrade, extra usage, cancel), and `shouldAutoOpenRateLimitOptionsMenu` can open it at the limit. Esc on it cancels ("Automatic continue cancelled. Your session will wait for you instead").

Hivemind (the lines are in the plan, section 2.1).

- F9. Autopilot types with `term.submit(text)` after its gate. `submit` wraps the text in bracketed paste and ends with `\r`, and `write` is raw. Autopilot idles only on `prompt` and `stop` events, and a `StopFailure` emits none, so a limit stop leaves Autopilot "running".
- F10. The hook writes `.hivemind/chat/<term>.json` only for the Hivemind manager terminal, and SessionStart rewrites the record from scratch. The hook's `now_iso()` is UTC with a `Z` suffix and whole seconds, so event timestamps compare as strings.
- F11. The status line writes `.hivemind/usage/<term>.json` with `rate_limits.five_hour` and `seven_day` (`used_percentage`, `resets_at` in epoch seconds). Claude Code drops a window once it passes. `GET /api/accounts` copies each live manager's `rate_limits` into `~/.hivemind/account-usage.json`.
- F12. The hub watches a workspace only while a Desktop client subscribes to it, and Desktop subscribes the open workspace only.
- F13. Task 19 measured that two Esc writes close together coalesce on ConPTY and 150 ms apart stay separate (`tests/test_parity_pty.py`).

Decisions.

1. D1, detection. The `StopFailure` hook, not the screen and not the account usage alone. The hook is structured, event driven, already wired, fires only for the turn that actually stopped and gives the exact text. Screen text needs a terminal emulator on the server (task 19's reader is client side) and breaks with any redraw change. Account usage at 100% does not prove the chat stopped. The hook writes raw facts (`limit: {ts, error, text}`) and the server classifies them (`resume.classify`): not `rate_limit`, spend or credit text, and text that is not a limit are ignored; a window word picks `five_hour` or `seven_day`; "hit your limit" or "usage limit reached" with no window picks the live window with the highest use; any other limit ("Opus limit") is `unknown`.
2. D2, reset time. The chosen window's `resets_at` from the manager's own usage file, with missing windows filled from `accounts.usage_map()[term.account]`. A named window that is missing or already past gives `unknown`. No text parsing (F4).
3. D3, margin. Send at `resets_at + 120` seconds. Two minutes lets Claude Code's own continue go first when it is active and covers rounding of `resets_at` and small clock differences. Hivemind then sees the new turn and sends nothing.
4. D4, message. A constant: "Your usage limit has reset. Continue the task you were working on when the limit stopped you, and don't redo work that is already done." With Autopilot on, `AUTOPILOT_SUFFIX` follows after a blank line so the continued turn still ends with an `AUTOPILOT:` line. Nothing from a file is ever typed.
5. D5, send procedure. In the terminal that hit the limit: a lone `\x1b`, 0.5 s, then `submit(message)`. The Esc closes `/rate-limit-options` if it opened (otherwise the paste and Enter would pick a menu option) and does nothing on an empty prompt. A relaunched terminal gets no Esc, because an unexpected startup dialog (trust folder) treats Esc as "exit". The gap keeps the Esc and the paste separate on ConPTY (F13).
6. D6, gates. Eleven checks in a fixed order in `resume.decide`: not armed, switch off, a manager `prompt` or `stop` event after the stop, the user typed after the stop, not yet due, no terminal, Claude not started or busy, approval pending, paused, terminal not quiet for 5 s, send. The first two do nothing, the next two skip for good, the rest wait. The list with reasons is in PLAN.md.
7. D7, app closed at reset time. The schedule is in `.hivemind/resume.json`. When the workspace opens again, Desktop starts the manager with the same chat, SessionStart writes the chat state, and the resumer sends after the gates, with no Esc. This is what Claude Code asks for in F6 ("send a prompt then to continue"). A workspace that is never reopened never gets the message. There is no expiry, because gate 3 cancels when anyone worked in the folder meanwhile.
8. D8, the user acted meanwhile. A sent prompt (gate 3) or a typed draft (gate 4) cancels the schedule for good. Recent keys (gate 10) only delay it. Starting a new chat (`fresh`) or opening another past chat cancels it in `create_terminal`.
9. D9, approval pending. Wait, never send. The `approvals` topic wakes the resumer when it is answered. A turn that stopped on a limit has no Claude-side permission prompt open, so only Hivemind's queue matters.
10. D10, Autopilot. One typing path (`TermSession.submit`) and two drivers that never send at the same moment: Autopilot only after a `stop` event while idle, the resumer only while the last manager turn event is the limit stop. Autopilot's code does not change. After an app restart Autopilot is stopped as today and the resumer still continues the chat.
11. D11, accounts. Keep waiting on the stopped account and keep LimitWatcher's "Switch to X" toast. If the user switches, the schedule is due at once on the new account: the stop belongs to the old account, and the user switched to get going again. A limit on the new account re-arms the schedule through its own stop.
12. D12, default on. The switch is global (`auto_continue` in `~/.hivemind/ui.yaml`, default true), like `chat_autostart`. It matches how the user thinks about it ("when I hit my limit") and all workspaces share one plan.
13. D13, loop guard. A new limit with the same `resets_at` as the last message was sent for becomes `skipped`, so there is at most one message for each reset window.
14. D14, delivery check. 60 seconds after sending, with no manager `prompt` or `stop` event since the send and Claude not busy, the state becomes `failed`. The chip never claims a send that did not land.
15. D15, background workspaces. The hub watches only the open workspace, so every `chat` wake scans all live manager terminals (one small JSON read each). All managers on one account stop together, so the open workspace's stop arms the others.
16. D16, timers. One asyncio timer for each workspace that is armed or sent. Delays are capped at 300 seconds and every check compares wall-clock time, so a laptop that sleeps through the reset still continues within 5 minutes of waking. No timer runs faster than once a second, and nothing runs while no workspace is armed.
17. D17, Claude Code's own setting. Hivemind does not change `autoContinueAtUsageLimit`. Writing it means editing the user's Claude settings (user-only), and passing it in `--settings` would make it a flag-sourced value that hides the user's own `/config` toggle.
18. D18, security. `.hivemind/resume.json` joins the locked tool files, so agents cannot plant a schedule. A planted or corrupt file loads as defaults field by field (the `autopilot._merged` pattern), numbers must be finite and not negative, text is capped at 300 characters, and only the constant message is ever typed.

Deviations from the plan, found while building.

- The ConPTY test writes the chat-state `limit` itself. `test_a_due_continue_types_escape_then_one_paste_on_a_real_pty` adds the `limit` to the chat state file after the fake Claude has started and saves the armed schedule, then broadcasts `chat`. It proves D5 on a real ConPTY (the key log shows `1b` as its own token, then one paste ending in `\r`). The hook side is covered by `tests/test_chat_hook.py`.
- `_drop_resume` in `terms_api.py` cancels only when a new manager starts. The plan cancelled on any manager create request with `fresh` or a different `session_id`. `TermManager.create` returns the running manager when `replace` is false, and Desktop posts a create request whenever a Claude tab mounts, so a request that starts nothing must not cancel the schedule of a chat that is still running. Tests: `test_a_fresh_request_on_a_running_manager_keeps_the_schedule` and `test_a_plain_resume_keeps_the_schedule`.
- The delivery check looks for events since `sent_at` minus 1 second. Hook timestamps are whole seconds, so a `prompt` event written in the same second as the send would otherwise compare as older than `sent_at`. The extra second cannot count an old event, because gate 3 only lets a send through when no manager `prompt` or `stop` event is newer than the stop.
- Idle time is infinite for input only; output counts from terminal start. `last_input == 0.0` (the user never typed) is treated as infinite idle, because the monotonic clock has an arbitrary start and a subtraction from 0 can be under 5 seconds on a freshly started machine. `last_output` defaults to `time.monotonic()` when the terminal is created, so a new terminal counts as quiet only after 5 seconds of its own life.
- Gates 6 to 9 recheck every 30 seconds (`RECHECK_S`). The plan relied on hub events alone for them. The timer is a safety net for a missed event, and it stays far under the once-a-second limit.
- A repeat stop after a send is usually `unknown`, not `skipped`. A second limit stop arrives after `resets_at + 120`, so the window has already passed and `pick_reset` finds no live window, which is `unknown` with nothing sent. The loop guard (D13) only fires when usage data still shows the same live reset. Both outcomes send nothing.
- D13 loop guard, observed behavior. After a send, a repeat stop either re-arms for the next live window (new `resets_at`, so one more message for that window) or becomes `unknown` (nothing sent). Both are bounded to one message per StopFailure, and the loop guard stays as a backstop for the case where usage data still shows the old reset.
- Wrong chat check. `resume.decide` takes `same_chat`, computed in `Resumer.step` as true when the stored `session_id` is empty, the live chat state has no `session_id` yet, or the two match. It is checked right after `typed_after` and skips with `OTHER_CHAT`. This covers the app being closed over the reset, the user starting claude in the folder from another terminal (SessionStart repoints `.hivemind/session.json`), and Desktop reopening and resuming that chat. An empty live `session_id` does not skip, because a relaunched terminal has no chat state until SessionStart runs, and the `started` gate already holds the send back until it does.
- Send order. The `sent` state is saved before anything is typed, so a failed save types nothing. Hivemind then writes the Esc, waits `ESC_GAP_S`, and submits only if the terminal is still alive and no user input arrived since just before the Esc. Otherwise the saved state goes back to `armed` with the quiet-wait reason and a `QUIET_S` timer, so the next step can send. At most one message goes out per stop.
- `resume.cancel` no longer takes a `now` argument, and the sent-state wait is capped at `CAP_S` like the armed wait.
- The desktop hooks pass `queryClient` explicitly (`useQuery({...}, queryClient)`), as the other hooks in `lib/queries.ts` do. The plan's snippets left it out. This uses the same client that `applyChange` invalidates and works in tests that render `UsageBar` and `SettingsView` without a provider.

Skipped on purpose.

- Parsing the reset time from the text; a server-side screen reader; a "Continue now" button (the user can type); a palette command (`commands.ts` belongs to task 19 wave 3, and both controls are clickable buttons); an expiry for old schedules; continuing in workspaces that are never reopened.
- The `CLAUDE.md` layout list should gain a line for `src/hivemind/resume.py`. Changing `CLAUDE.md` is a user-only action, so it is left to the user.

### Shortcuts

- shortcut: the classifier reads Claude Code's English limit text ("hit your ... limit", "usage limit"), so a wording change makes a real limit look like a transient error and nothing is sent; update `LIMIT_RE` and the fixtures in `tests/test_resume.py` when a Claude update changes the text.
- shortcut: the reset time comes from the status line's `rate_limits`, so a folder where the status line never ran and no other manager reported the account has no reset time and the chip says Hivemind can't tell; read the time out of the limit text if that happens often.
- shortcut: the generic limit message picks the live window with the highest use, which can be the wrong window when both are close; the text names the window in every message seen so far.
- shortcut: a model limit ("Opus limit") is `unknown` and never continued, because its reset is not in the usage data; add a model window when Claude Code reports one.
- shortcut: one schedule for each workspace, so a second limit stop replaces the first schedule; keep a list if two chats in one folder ever stop together.
- shortcut: a stop in a workspace that is never opened and has no live manager waits in the chat state file until the workspace opens; nothing scans closed workspaces.
- shortcut: Esc before the paste is sent only to the terminal that hit the limit, so a relaunched terminal whose own Claude Code menu is open gets the paste into that menu; no case is known where a resume opens one.

### By-hand checks

Nothing below has run yet. After U1 and U2 land, in the installed app on Windows 10. A real limit is needed for the full path, so the check has three parts.

1. Settings > Claude Code shows "Continue after a usage limit: On". Turn it off and on; `~/.hivemind/ui.yaml` holds `auto_continue`.
2. Simulated stop, done by the user because `.hivemind/chat/` is locked for agents: with Claude idle, add a `limit` object with a current `ts` and the text "You've hit your session limit · resets 3pm" to `.hivemind/chat/<term>.json`, and make sure the usage bar shows a 5-hour reset. The chip shows "↻ Continues at <reset + 2 min>". Click "Don't continue": the chip shows "Cancelled by you." and fades after 15 minutes.
3. Real limit, when it happens: leave the chat. After the reset the chip says "Sent continue at ..." and Claude carries on. Repeat once with the app closed over the reset, then reopen: Claude continues after it starts.

## 2026-11-23 Chat view removed (task 21)

The plan is `.hivemind/plans/0021-remove-the-hivemind-chat-and-keep-only-t.md`. PLAN.md keeps a short pointer where the chat view and "Chat parity (task 19)" sections were.

The user's words: "Ok lets remove the whole Hivemind chat and just keep the terminal only. Continue the rest of the updates". Decision: delete outright with no flag, the way task 9 removed waves, and leave old data files on disk.

Design B rolled back. Design B (task 16) kept the real `claude` in the PTY and built a chat on top of its transcript. Keeping that chat at parity with the terminal (task 19) needed a second copy of Claude's interface: a transcript parser, a composer with pickers, a screen reader, key forwarding, interactive approval cards and a ledger of 85 parity rows. The user chose to keep only the terminal.

Removed:
- Server: `chatlog.py`, `hunks.py` (only the chat's reject-hunk route used it), `server/chat_api.py` (the chat socket, reject-hunk and attachments routes), `slash.py` with `GET /api/claude/ws/{slug}/commands`, and `GET /api/ws/{slug}/files/find` with `search.find_files` and its helpers.
- Desktop: ChatView, the composer and its pickers, ChatApprovals, ChatChanges, TestCard, `lib/chat.ts`, `lib/slash.ts`, `terminal/answering.ts`, the Preview tab, the bus events `files:open`, `chat:find` and `composer:insert`, the `copy` and `onPath` props of Markdown, and the chat socket in the preview harness.
- Tests and docs: the parity ledger (`parity.json`, `test_parity_meta.py`), the chat tests, and the chat parity parts of PLAN.md, docs/TESTING.md and docs/desktop/README.md.

Kept, and why:
- The Claude section keeps the internal id `chat` (section, view, `hm desktop --view chat`, deep links and the persisted `view`). It is titled "Claude" and shows only the terminal. This avoids a view mapping, a migration of `view` and any dead click path, because every route into the section now shows the terminal.
- Past chats (ChatsDialog, `GET /api/ws/{slug}/chats`, Ctrl+Shift+H) and the labels "New chat" and "Past chats". They resume Claude sessions in the terminal.
- MiniComposer, without the answering lock. It types into the PTY through `sendPrompt`, and Claude queues a prompt typed while it is busy.
- The manager session state file `.hivemind/chat/<term>.json`, the hub `chat` topic and the policy locks. The busy warnings (`chat_busy`), the account switch, the usage-limit resumer and `_drop_chat_state` still use them. The file format is unchanged, including `attention` and `transcript_path`, which nothing reads now. Dropping them is a follow-up.
- The fake Claude program `tests/fixtures/fake_claude.py` and the `parity_claude` fixture, because the task 20 test of a due continue on a real PTY needs them. The test file `test_parity_pty.py` is renamed `test_pty_input.py`.

Corrections to the manager's first brief, found in the code: Past chats and the `.hivemind/chat/` files had to stay; `hunks.py` could go; `/files/find` and `files:open` had no other user; the CP5 and CP6 files (`lib/screen.ts`, `lib/ptyKeys.ts`) were never built.

Questions and plans (CP4 removal). The hook no longer queues `question` or `plan` entries or waits for a card. AskUserQuestion and ExitPlanMode print nothing from PermissionRequest, so Claude shows its own dialog in the terminal.
- The early branch in `on_PermissionRequest` stays, so these two tools never reach `_approval`. The fix from 4.26 that stops a bare allow for them, with auto-approve on or a remembered rule, holds in every session.
- `approvals.pending()` hides entries with `kind` `question` or `plan` left by an older version, and posting to one gives 404. They are deleted after `STALE_PENDING_S`.
- Approval decisions are `approve` and `reject`. An old client that posts `answers`, `note` or `mode` has them ignored; one that posts `pass` gets 422.
- The hardening stays: exclusive create of the decided file, `DECIDED_FILE_MAX` and `_poll`. The residual same-user forging note under task 19 stays accurate for tool approvals. A decided file over 64 KB now returns None, so Claude's own prompt shows.
- This change gets an Opus security review.

Preview and the CSP. The Preview tab goes and `frame-src` in `tauri.conf.json` returns to `blob:`. The localhost entries existed only for Preview; the PDF viewer needs `blob:`. Dev servers still run in Team view shells. This is cheap to reverse if the user wants Preview back as its own page.

Store. Version 2 drops `claudeView`, `drafts` and `promptHistory` and keeps every other field. Unsent chat drafts are lost, so the release note asks users to copy any draft before updating. A saved `view: "chat"` opens the Claude section. Task 19's theme step moves to version 3 (Amendment 6 in the task 19 plan).

Follow-ups, not in this task:
- Drop the unused `attention` and `transcript_path` fields from the state file.
- Task 22's Gelato station reads `attention` from the chat state file, so the follow-up that drops unused fields must keep `attention`.
- Rename `parity_claude` to `fake_claude_pty`.
- Decide whether Preview returns as its own page.

## 2026-11-23 Gelato station (task 22)

The plan is `.hivemind/plans/0022-gelato-connect-station-in-hivemind-deskt.md`; Amendments 2 to 4 at its end change it. The design and the file contracts are in PLAN.md under "Gelato station (task 22)". This entry was written by task 23's unit U0, because task 22's docs unit G0 had not run.

The user's answers: all four areas (orders and print jobs, workflows and setup, inventory and procurement, quotes and shipping); observe, and act on the account only after a confirm; a section in Hivemind Desktop switched on per workspace, on for Work. Design constraint: Hivemind never runs the Gelato CLI and never calls Gelato. The Work manager's Claude runs the skills and writes result files that the station renders.

Verified facts (code and the installed plugins, read for the plan on 2026-11-23; the line numbers that wave 1 code depends on were re-checked at commit cb7b115).

- Fact 1. Hivemind never calls Claude or an API and opens no non-localhost connection. Polling is never faster than once a second, status is never colour only, and there are no inline comments (`CLAUDE.md`, `docs/DEVELOPMENT.md`).
- Fact 2. `TermSession.submit` writes a bracketed paste plus `\r` (`server/terms.py:219-221` at cb7b115). `write` swallows errors and does nothing after exit. `note_input` tracks only the user's typing. Autopilot types through `term.submit` in `try_send`, gated only by `autopilot.may_send`; Resume types through `term.submit` after a lone ESC. Before task 22 nothing recorded Hivemind's own writes, so the station, Resume and Autopilot could type within the same second.
- Fact 3. The resumer already gates on the chat state `.hivemind/chat/<term>.json` (`term`, `busy`), pending approvals, `control_paused`, and output and input idle against `QUIET_S = 5.0`. The hook writes `busy` and `attention` into that file (`hook.py:328`, `:376`, `:930`, `:938`, `:944-946` at cb7b115). Task 21 kept the format, `attention` included.
- Fact 4. The client path `terminal:send` posts to `/api/terminals/{id}/input`. The station does not use it, because the confirm must be checked on the server.
- Fact 5. Toolkit switches live in `toolkit.py` `TOGGLES`; plugin detection reads `<claude home>/plugins/installed_plugins.json`; the manager-section tool lines come from `toolkit.instructions`; `PATCH /toolkit` saves a switch and provisions again; the Tools drawer renders every toggle row the same way. The Work workspace's `toolkit.json` had no `gelato` key.
- Fact 6. The hub maps paths to topics with `TOPIC_RULES`, watches `.hivemind/` recursively and ignores `.tmp` names. The desktop maps topics to query keys in `TOPIC_KEYS`.
- Fact 7. `policy.py` holds `TOOL_FILES`, `LOCKED_FILES`, `LOCKED_DIRS`, `LOCKED_REASON`, `LOCKED_CMD_RE` and `LOCKED_PATH_RE` together (`policy.py:35-44` at cb7b115). A missing `agent_type` means the manager.
- Fact 8. Approvals are decided with exclusive create (`open(..., "x")`).
- Fact 9. `paths.claude_home()` honours `CLAUDE_CONFIG_DIR`. The manager runs on its account's home. Hivemind already reads single keys from Claude settings files (`plansDirectory`, `statusLine`) from `<root>/.claude/settings.local.json`, `<root>/.claude/settings.json` and `<claude home>/settings.json`, as `utf-8-sig`, skipping unreadable files. `slash.py`'s `_read` and `_front` (deleted by task 21) are in commit 1f9d88e.
- Fact 10. On the user's machine `installed_plugins.json` (version 2) lists `gelato-connect-apis@gelato-connect` 1.12.0, `gelato-connect-product-knowledge@gelato-connect` 5.2.3 and `gelato-connect-setup@gelato-connect-skills` 0.1.4, all enabled in `~/.claude/settings.json`. The `gelato-connect` marketplace is the folder `~/.gelato-connect-skills/marketplace`.
- Fact 11. The Gelato API skill (`api-core/SKILL.md`) says: data is data; every read, write and delete login needs its own browser approval; tokens stay in memory in a loopback broker and `session_id` is never saved; read-write only for a concrete reviewed write; a delete grant names one command; order cancellation is delete tier; no tokens or paths in purposes; bodies go through `--body-file`; `--facility` is required for commit and delete; use the package CLI only.
- Fact 12. `catalog.json` keys operations by `skill/command` with `permission` query, commit or delete (120, 65 and 12 operations), across 39 resource skills plus api-core.
- Fact 13. The setup plugin's `notice.py` reads `installed.json` and `latest.json` under `GELATO_CONNECT_HOME` or `~/.gelato-connect-skills`, as a hook of the manager Claude, whose environment is the server's minus `STRIP_ENV`. The same folder holds `session.json`, which Hivemind must never read.
- Fact 14. The desktop registry has no view parameters; `ViewId` is a flat union in the persisted store. The icon test pins the export count and compares every icon with its SVG. The rail button count is `SECTIONS.length + 1`.
- Fact 15. `.git/info/exclude` already covers `/.hivemind/`.
- Fact 16. `tests/test_guardrails.py` scans for network and subprocess use; agent-reachable surfaces get attack tests in `tests/test_security.py`.
- Fact 17. The Gelato CLI (`scripts/gelato.py` calls `gelato_connect_api.cli.main`) uses argparse with `allow_abbrev=True`, so an unknown `--body` matches `--body-file` by prefix and an exact name wins. Catalog commands get one flag per catalog parameter, named by `catalog.flag(name)`, and every such flag takes a value; there is no `store_true` flag on query, commit or delete. A boolean parameter takes the text `true` or `false`. In catalog 1.12.0 the 77 commit and delete operations have 60 path parameters (49 strings, 11 ints), none boolean. Every commit and delete takes `--session-id` and `--facility` (compared after `strip().casefold()` with the session's facility), `--body-file` when it has a body, and `--idempotency-key` for most POSTs. `--purpose` on `auth login` is required, non-blank, printable and at most 1000 characters. `--body-file` is strict UTF-8 JSON, at most 5 MiB, with duplicate keys and non-finite numbers refused.
- Fact 18. Task 21 kept the `chat` section and view ids (titled "Claude", `IconChat`, no lucide in the rail), deleted `slash.py`, kept the chat state file with `attention`, and set store version 2, moving task 19's theme step to version 3.

Decisions:

- D1. The station types from the server through `term.submit`, never through `terminal:send`, so the confirm click is the only path to a run prompt and the server validates and writes the decision in the same locked step.
- D2. Refuse, never queue. A closed gate answers 409 with the reason and the UI offers retry. There is no timed refresh, because no existing scheduler fits.
- D3. The ten gates in PLAN.md, in that order, mirror `resume.decide` and add `attention`, Autopilot and the Hivemind write marker. The last check and the submit run in one worker thread with no `await` between them. Amendment 4 replaced the accepted few-millisecond window between the station, Resume and Autopilot with `TermSession.claim`, which checks and sets the marker under the session lock.
- D4. One folder, `.hivemind/gelato/`. The manager writes results, drafts, outcomes, scratch and `session.json`; only the server writes `decisions/` and `contract.md`; subagents and workers read and never write.
- D5. The contract lives in `contract.md`, written by the server: short prompts, one versioned source, and it survives compaction. Its text is agreed verbatim as PLAN.md quotes it.
- D6. Confirm freezes the draft. The decision record holds the validated draft copy, its sha256 and `body_sha`; the exact body bytes go to `decisions/<id>.body.json`; the server re-hashes that file right before every submit and types nothing on a mismatch. What runs is byte-identical to what the user saw.
- D7. Confirm requires the hash the client saw.
- D8. Draft validation is strict and never rewrites the body or the args: a per-command flag allowlist from the catalog, a denylist backstop that wins even over the catalog, values that cannot start with a dash, ints kept as ints, JSON booleans refused (the contract says to write `"true"` or `"false"`). Display text is cleaned.
- D9. Plugin enabled state comes only from `enabledPlugins` booleans in the three settings files, later file wins. The loader drops everything else at once and never logs a settings file.
- D10. The Gelato home is read for versions only: a two-name allowlist (`installed.json`, `latest.json`) with a denylist backstop for session, token and secret names. The home is `GELATO_CONNECT_HOME` from the server's environment, else `~/.gelato-connect-skills`.
- D11. One rail section "Gelato" with a hive-style `IconGelato`, and four views. One `gelato-area` view with an unpersisted area switch replaces four area views, because a view parameter would need a persisted field and a store version bump.
- D12. The commit guard was optional (unit G10). Task 23 builds it, because the user said "proceed with everything recommended".
- D13. Pending refresh state is in server memory, per workspace and area, and lost on restart. A pending area shows "timed out" after 15 minutes and may be refreshed again.
- D14. Answers to Ask prompts stay in the Claude terminal; only dashboards, session, drafts and outcomes are files.
- D15. Typed text is constants plus validated tokens. The run prompt has no file-read instruction and no free text; Hivemind builds `--purpose` itself. The only free text typed is the user's own Ask text after `clean_ask`.
- D16. "Send to Claude again" works only for drafts this server process confirmed, held in memory, so a decision file planted in mod mode never leads to a typed run prompt. In mod mode an agent could still change the frozen body after Hivemind's last re-hash and before Claude runs the command; past that point the station relies on Gelato's own browser approval, which the user grants for every read-write or delete sign-in.

Wave 1 review (G1, G3, G11 in commit cb7b115). The Opus security review failed twice and closed as PASS by manager decision after the third exchange.
- The manager could replace or delete the station's decisions and contract by naming the station folder itself (`cp`, `tar -C`, `rm -rf`, wildcards, a trailing `..`). The station folder root is now locked for every tier, including through `bash -c`.
- Gelato session and token files were readable through `./`, `//`, wildcards, `cd` and a bare-folder Grep. `GELATO_SECRET_CMD_RE` and the bare-folder secret path check close these, including `cat ~/.*/session.json`.
- `GELATO_CMD_RE` uses `(?![\w-])` instead of `\b`, so `.hivemind/gelato-notes.json` is not caught.
- Accepted: subagents cannot copy, pipe or pass station result files to scripts (the Read tool, `cat`, `rg` and `jq ... > out` still work), the same as the approvals folder; a write program naming `.hivemind/*` is denied; grep or rg for the literal Gelato folder name prompts (git grep does not); `cp -r` of the station folder out is denied.
- Running the Gelato CLI by its plugin-cache path got the `.claude` control Approve on every call. Task 23 planned a narrow exception for it (P1 part A) and then removed it; see D17 under task 23.

Shortcuts:
- No timed refresh.
- Ask answers live only in the terminal.
- Pending is kept in memory. There is no "unanswered" detection, only the 15 minute timeout.
- The millisecond typing window D3 accepted; Amendment 4's `claim` later closed it.
- The mod-mode residual risk after the body re-hash (D16).
- `enabledPlugins` is read from the settings files.
- A `GELATO_CONNECT_HOME` set only in Claude's settings `env` is not seen (D10), so the update panel can be wrong then.
- "Ask about this row" is deferred.

## 2026-11-24 Accessible, roomy and simple desktop (task 23)

The plan is `.hivemind/plans/0023-accessible-roomy-and-simple-hivemind-des.md`; its Amendment 1 overrides it where they differ, and plan 0022 Amendments 3 and 4 carry the Gelato changes. The design is in PLAN.md under "Accessible, roomy, simple desktop (task 23)". The base is commit cb7b115, with tasks 21 and 22 wave 1 committed. Every unit runs on Opus at high effort.

Citations. U0 re-checked facts F1 to F54 of plan 0023 section 2 against cb7b115 with `git show`, so parallel edits did not count. No fact changed. A few line ranges moved and are logged in task 23's Log (the rail button spans `Rail.tsx:33-52`, the hive-tokens `:root` block ends at `:234`, `outline: none` also appears in `shell.css`, `base.css` and `hive.css`, and the preview harness imports CSS at `:26-30`). The registry versions of axe-core and user-event were not re-checked, because that needs the network.

Decisions D1 to D25 are listed in PLAN.md with their reasons. The ones that change behaviour, a default or a file format:
- D1 and D2. Navigation changes only sections. The rail becomes Claude, Tasks, Team, Code and Gelato, with Workspaces and Settings at the bottom. "Dev tools" mixed agent logs with git, GitHub held one view, and Workspaces mixed the workspace list with pages inside a workspace. View ids stay, so deep links and the saved view keep working and no view id is migrated.
- D3. The rail shows visible labels and grows from 64 to 76 px. Icon-only navigation is hard for new users and for voice-control users, who say the visible name. This is a design deviation from the Hive glass package.
- D5. Below 640 CSS px a Menu drawer replaces the rail, which keeps navigation at 200 percent zoom without adding a top bar.
- D6. App zoom through Tauri, 0.8 to 3.0. The clamp went from 2.0 to 3.0 in Amendment 1 so a 960 px window reaches 320 CSS px for WCAG 1.4.10. WebView2's zoom keys stay off because they bind Ctrl+0. Ctrl+= and Ctrl+- are skipped inside the terminal so Claude Code gets them.
- D8. Terminal screen reader mode is a persisted switch, off by default, because screen readers can't be detected and the mode costs speed on large output.
- D10. `--honey-text` for honey used as text; only the `color` property moves to it.
- D11. Spacing and type tokens, and no raw px in padding, margin, gap or font-size (0, 1px and 2px exempt).
- D12. Toasts: errors and toasts with an action stay until closed, because a timed error fails WCAG 2.2.1. Info and success last 6 s and pause on hover or focus.
- D13. `run()` failures get a title that names the action, and a network error tells the user the server restarts on its own.
- D14. Store version 3. A saved `themeId` of `"hivemind"`, or a missing one, becomes `"night"` with a one-time "Use Classic" offer. Pre-paint maps it only for stores below version 3, so a user who picks Classic after the update keeps it. An unknown saved view becomes home.
- D15. `VIEW_IDS` in `store.ts` is the list of view ids; the launcher test keeps `desktop.VIEWS` equal to it.
- D16. Gelato is on by default since task 23; `OPTIONAL` keeps it out of Tools missing. `toolkit.json` gains `toggles_version` 2. A stored `gelato` counts only with version 2, because older files hold the old default `false` that `set_enabled` and provisioning wrote back, and treating that as the user's choice would leave Gelato off in every existing workspace. `set_enabled` now writes only its own key, and provisioning saves the raw file plus `provisioned`.
- D17. Unit P1 built G10, the commit guard, and dropped the `.claude/` exception (part A). The plan wanted the exception because a prompt on every Gelato query teaches people to click Approve without reading. During the build P1 found that `hook.py` drops every non-GitHub Approve (2026-11-10, "Only GitHub-related actions get a Hivemind popup"): the `.claude` control Approve on a Gelato query already went to Claude Code's own permission flow, so the exception changed nothing at the hook, and G10's Approve was dropped the same way. Manager decision on 2026-11-24:
  - G10 returns `GelatoWrite`, a subclass of `Approve`, and `hook.py` routes it to the Hivemind approval popup through `_approval`, the same way as a GitHub action. An unconfirmed Gelato `commit` or `delete` writes to the user's real business account, and plan 0022's rule is one popup for every real write.
  - Part A and its tests are removed, and so are G5's "Turn on for queries" button and any `explicit` field on the toolkit row. A Gelato query by the manager may still show Claude Code's own permission prompt.
  - Kept: G10, the decision body-file skip in `_hard_denies` (plan 0023 A1.2 as changed by A2.1), the Gelato venv as a global place, and the `ARG_DENY` prefix check in `gelato_station._denied`.
- D18. axe-core directly with a 20-line helper; vitest-axe 0.1.0 is old. `axe-core@4.14.1` and `@testing-library/user-event@14.6.13` are the only new dev dependencies.
- D23. Ratchets let later units fix things without editing shared test files; unit Z sets both to zero.
- D24 and D25. Focus moves to the view's `h1` on every view change, the window title names the view and workspace, and disabled rail items use `aria-disabled` so they stay findable.

Task 19's remaining units:

| Task 19 unit | Decision | Where |
|---|---|---|
| V1 Home tiles, Team, Notepad | Kept and merged; the Home archive toggle nested in a disabled card is fixed here | V1 |
| V2a Board, TaskDrawer, Plans | Kept and merged, plus the Move to… menu as the non-drag way to move a card | V2a |
| V2b Review and the diff contrast test | Merged with V2c; the diff contrast check moves into `contrast.test.ts` | V2bc, U1 |
| V2c Build, ToolsDrawer as a glass Drawer | Kept; ToolsDrawer uses the shared Drawer and its Tab trap | V2bc |
| V5 Settings | Changed: store fields go to U5, Shade titles to C1, the Settings UI to V5, plus an Accessibility section | U5, C1, V5 |
| V3a source control, V3b files, V4 GitHub | Merged; all are in the Code section | V3ab |
| V3c Activity, Channels, Memory, Security | Kept; now the Team section's logs | V3c |
| C1 terminal frame | Kept and merged with the xterm accessibility work | T |
| C4 Hive drawer | Dropped (D19) | none |
| D1 store version 3 | Merged | U5, U1, Z |

Task 19 closes when task 23 closes.

### Final colour values (U1)

The contrast test decided these. Each one is the first value that passes on every surface it is used on.
- Classic light: `--success` #127549 (the plan's #137a4c failed diff-add text on `--success-soft` at 4.38:1), `--warning` #8f5800, `--danger` #b3261e, `--focus` solid #7a5a00, `--honey-text` #7a5a00, `--syntax-primitive` #a85400 (was #b45a00, 4.37:1), `--syntax-type` #0a7a73 (was #0b7f78, 4.46:1).
- Classic dark: `--honey-text` is `var(--honey)`; `--syntax-comment` #8b939e (was #7d8590, which failed 4.5:1 on the dusk raised and glass surfaces, and the hive themes inherit it).
- Classic `--line-control` is its own token instead of an alias of `--border-strong` (1.6:1 dark, 1.4:1 light): #65656e dark and #8c887d light, both at least 3:1 on the background and raised surfaces. `--border-strong` is unchanged.
- Hive themes, recorded as design deviations in the `hivetokens.test.ts` tweaks: night `--idle` #7a746b (was #5a554e, 2.66:1), dusk `--idle` #78726a (was #6a645b, 2.70:1 on glass), dusk `--line-control` rgba(255,255,255,0.35) (was 0.33, 2.98:1 on glass), and `--rail-width` 76px. The contrast theme gets `--syntax-comment` #a8afb8 (7:1). `--ink-muted` already passed in every hive theme. `--honey-text` is `var(--honey)` in night, dusk and contrast.
- OpenCode: `themeVars` runs `ensureContrast` on `--text`, `--text-2`, `--muted` and the status and syntax tokens (4.5:1 against `--bg` and `--surface`), and emits `--honey-text`, `--accent-ink`, the diff text colours, and a solid `--focus` and `--line-control` at 3:1. `--focus` was 0.55 alpha before. Terminal ANSI colours keep the raw palette. All 72 variants pass.
- The plan's `--diff-add-bg` and `--diff-del-bg` don't exist. The pair test uses `--success-soft` and `--danger-soft` over `--bg` and raised, which is what `DiffView.css` paints.
- Disabled `.btn`, `.hv-btn` and `.hv-switch` use `--ink-faint` text and a `--line-soft` border instead of opacity, so the contrast test measures them.

### Deviations accepted during the build

- WCAG 1.4.10 reflow. The two-dimensional surfaces (terminal, diff view, board body, file tree and code editor, Gelato's ResultTable, GitHub runs) carry `data-scroll-2d` and scroll inside themselves. Everything else reflows at 320 CSS px, and the Playwright overflow check skips the marked elements.
- WCAG 3.3.7 redundant entry. The board's "New task from a column prefills that column" was dropped. 3.3.7 covers information the user already entered in the same process, and the column never was. A prefill would need a status field on the create route and NewTaskDialog changes nobody asked for.
- WCAG 3.2.2 on input. Settings, Claude panel position no longer offers Full window, because choosing it switched the view to Claude. Full window stays in the palette and the terminal header.
- WCAG 1.3.5 is not applicable: Accounts shows the email and has no personal-data input.
- Home merges "Add a folder" and "New workspace" into one primary, "Add a workspace…".
- Settings has an About section (Third-party notices, Version, Local server) beyond the plan's six.
- `pointer.test.ts` allows `lib/overlays.ts` as a pointer-down file. It records where a press started and runs no action.
- `gelato_station._denied` refuses an arg key of 3 or more characters that is a prefix of an `ARG_DENY` word, even when the catalog has a real flag by that name (for example `state`, a prefix of `state-dir`). It fails closed on purpose; such a change goes through Ask instead of a draft.
- The drafts Changes table lists every leaf of the body. A leaf equal to Claude's `before` is labelled "Sent as reported" instead of being left out, so Claude can't hide a field by copying it into `before`.
- GelatoArea wakes once at `written_at` plus the stale time, so Stale shows without a refetch. The announcer clears first and speaks on the next frame, so the same message can be said twice.
- Emoji variation selectors are stripped from scanned files (see "Hidden characters").

### Hidden characters

`scan.HIDDEN_CHARS` gained U+061C, U+034F, U+115F, U+1160, U+3164, U+FFA0, U+180B to U+180D, U+FE00 to U+FE0F, U+E0000 to U+E007F, U+2028 and U+2029. The hook strips these from the `.hivemind` files it scans, so emoji variation selectors are removed there. That changes only how an emoji is drawn; U+200D (ZWJ) was already stripped, so joined emoji were already split. The Gelato station strips the same set from display strings.

### Gelato station: what landed

- Gelato is on by default in every workspace (D16). "Hide Gelato here" turns it off for one workspace. "Turn on for queries" and any `explicit` toolkit field were dropped with part A (D17).
- Plan 0022 Amendment 2's accepted L7 holds: subagents can't copy, pipe or pass station result files to scripts. The Read tool, `cat`, `rg` and `jq ... > out` still work. This matches the approvals folder.
- The confirm screen lists every body leaf, real changes first, then the rows labelled "Sent as reported". The detail pins the version you read and says "This draft changed while you were looking." Non-ASCII keys and values are tagged and counted in the Confirm modal. Draft numbers over 2^53 are rejected.
- Copy cell and Copy row in the dashboards replace tabs and line breaks with spaces and put `'` before a cell that starts with `=`, `+`, `-` or `@`, so a spreadsheet doesn't run it as a formula.
- The decision body-file skip: a confirmed commit reads its frozen body from the locked `decisions/` folder. `_hard_denies` skips the lock for that one `--body-file` value only when the caller is the manager, the command runs the real Gelato CLI from its plugin-cache path, the hook cwd is the workspace root, and the value is `decisions/<draft id>.body.json` (relative, or absolute under this root) and appears once. Copies, moves and redirects into `decisions/` stay locked.

### The G10 guard

`policy._gelato_write` runs right after `_hard_denies` in `_check_command`. It finds every shlex token that names the CLI (`gelato.py`, `gelato-connect-api`, `gelato_connect_api`) and takes the first non-flag token after it. The subcommand check is an allowlist (task 23 wave 6): the command is a Gelato write unless that token is literally `auth` or `query`. So `$c`, `${x:-delete}`, `$(echo delete)`, backticks, `d?lete`, `[d]elete`, `{delete,query}`, `%c%`, PowerShell `$c='delete'` and `Query` all count as writes. A CLI token that ends its segment (nothing after it, only flags after it, or a `;`, `&`, `|`, `(`, `)`, `<` or `>` right after it) also counts, which covers `... | xargs python gelato.py`. One exception keeps reading the script quiet: when every program in the command is a plain reader (`_only_readers`, the same check that clears GitHub readers), only a literal `commit` or `delete` counts, so `cat gelato.py` and `rg main gelato.py README.md` raise nothing, while `cat $(... | xargs python gelato.py)` is not a plain reader and still asks. `GELATO_WRITE_RE` still runs as a second net for literal `commit` and `delete`.

A literal `commit` or `delete` passes only when a confirm decision from the last 3600 s matches the skill, command, tier, facility, the exact flag set and the arg values in sorted order, has no outcome yet and no `decisions/<id>.used`, and, for a body, names `decisions/<id>.body.json` with the recorded sha256. Every other verb returns `GelatoWrite` without reading a decision. A confirmation works once, within one hour of the confirmation: one decision matches at most one invocation per command (`X && X` asks), and when the hook lets a confirmed write through it creates `decisions/<id>.used` with an exclusive create. If that create fails (a race with another hook, a lock, a full disk) the hook denies the command with "it could not record that this confirmed Gelato change is running" and still exits 0. The hook creates `.used` only when the command is not denied, but before the approval popup, so a write that also needs the popup and is then rejected uses up its confirmation; the user confirms the draft again. `decisions/` is already locked from agents. The station's prune removes `.used` files with the decisions.

Hivemind also re-tokenises a quoted string that mentions gelato and has spaces (`bash -c "..."`), but not one that is itself the script path, so a quoted path like `"C:/Users/Home Dir/.../gelato.py" query` stays one token and is not read as a bare script with no subcommand.

Resend still types the run prompt for a draft this process confirmed, `.used` or not, because it checks only for an outcome. When the command already ran once, the re-typed commit or delete has no unused confirmation, so G10 shows the approval popup for it. That is the intended answer to a resend after a real run: the user sees the exact command again and decides. `tests/test_server_gelato.py::test_resend_still_types_after_the_command_ran_once` pins it.

How the hook treats `GelatoWrite`:
- Normal mode: Hivemind's approval popup, naming the skill and command, the same as a GitHub action.
- Mod mode: recorded as bypassed, like a GitHub action. A command that also touches control files keeps the control-only deny. In the same pass, mod mode stopped skipping the CONTROL_ONLY deny for a control command that mentions GitHub; before, trusted plus GitHub bypassed it.
- Auto-approve or a remembered rule: the write is recorded as approved, but the hook sends no permission decision in PreToolUse and none in PermissionRequest, so Claude Code's own prompt still covers the command.

Hardening from the P1 security review:
- Line continuations are joined first: `\` before LF or CRLF, a backtick before LF, `^` before LF.
- Any abbreviation of `--state-dir` (`--s` and longer) takes its value, so the next token can't hide the subcommand.
- `gelato.py.`, `gelato.py::$DATA`, `-m gelato_connect_api` (with `.__main__` or attached to `-m`) and nested `bash -c` and `pwsh -c` strings are caught.
- A later hard deny wins over the popup, and other Approve reasons are added to its text.
- A command over 20,000 characters that mentions gelato and also commit or delete asks. So does a command with more than 20 invocations.
- `GELATO_WRITE_RE` is bounded to 400 characters. `PUSH_RE` and `GIT_REMOTE_RE` are linear, through an atomic group instead of a length bound, because a bound would let a long argument skip the push prompt.

Accepted limits:
- A script path built from variables, and Python `-c` code that calls the CLI, are not seen.
- A script the manager writes into `.hivemind/gelato/scratch/` (or anywhere else) that calls the CLI, and a copied or renamed `gelato.py`, are not seen. No text check can close these: the command line names only the agent's own script. G10 is a prompt for the honest path and a speed bump for a confused agent, not the boundary. The real boundary is Gelato's own browser approval, which the user grants for every read-write and delete sign-in; without it the CLI holds no session that can write.
- `python gelato.py --help` and other bare calls ask, because the subcommand is missing. This is fail closed on purpose.
- 1 and 2 character arg keys (`s`, `st`) can still prefix-match a CLI flag in `run_prompt`, because the station has no catalog at run time. Prefixes of 3 or more characters are refused.
- A `CLAUDE_CONFIG_DIR` without ".claude" in its path makes the body-file skip refuse, so a confirmed commit with a body falls back to the lock and is denied.
- `--body-file=path` with `=` passes the lock check, but G10 asks, because `run_prompt` never types that form.
- Auto-approve still allows a whole GitHub command. This is a follow-up.
- Speed: with 200 fresh decisions and the match last, G10 takes 11 to 15 ms on Windows, because every decision file has to be opened and read (about 55 µs each). The budget is 20 ms for that worst case. The normal case, where the newest decision matches, stays under 8 ms.

### Code-execution MCP tools (wave 6 security review)

The final security review found that `.claude/settings.local.json` allowed every `mcp__serena` and `mcp__playwright` tool by prefix, and that `policy.check` passed every MCP tool. Current Serena (`git+https://github.com/oraios/serena`, 2.1.1.dev0) exposes `serena_repl`, a Python REPL with shell and file writes, and Playwright MCP exposes `browser_run_code_unsafe`. Either one runs code that never reaches the Bash checks, so it skipped G10, the `decisions/` lock and every hook deny.

- `policy.check` denies `serena_repl`, `execute_shell_command`, `browser_run_code` and `browser_run_code_unsafe` under any MCP server name (`mcp__<server>__<tool>`), first, for every tier, the manager included, with "Hivemind: run commands with the Bash tool so Hivemind can check them." The reason is a `policy.HardDeny`, and the hook never bypasses a `HardDeny` in mod mode, so the deny reaches Claude there too. If the policy itself crashes in mod mode the tool is allowed, like every other non-control call in that case; Bash is equally open then.
- `init.TOOL_ALLOW_RULES` names the tools one by one. Serena: `initial_instructions`, `get_symbols_overview`, `find_symbol`, `find_referencing_symbols`, `find_implementations`, `find_declaration`, `get_diagnostics_for_file`, `list_memories`, `read_memory`. Playwright: `browser_navigate`, `navigate_back`, `snapshot`, `take_screenshot`, `console_messages`, `network_requests`, `tabs`, `wait_for`, `resize`, `click`, `hover`, `type`, `press_key`, `select_option`, `fill_form`, `handle_dialog`, `close`. The rule for the list: a tool that runs no code and reads or writes no local file except Playwright's own screenshot folder. Serena's editing and memory-writing tools, and Playwright's `browser_evaluate`, `browser_file_upload`, `browser_drop`, storage, cookie, route, PDF, trace and video tools, are not allowed, so Claude Code asks for them. A tool upstream adds later is never pre-approved. `mcp__context7` keeps its prefix rule; its tools only fetch docs.
- Old settings: Hivemind wrote the exact strings `mcp__serena` and `mcp__playwright` into `.claude/settings.local.json` from plan 0008 on, and uninstall already treats those exact strings as its own. `ensure_tool_settings` and `init` remove those two exact strings and add the named tools; every other rule, including a user's `mcp__serena__<tool>`, stays. A user who had typed the bare prefix rule by hand loses it and gets Claude Code's prompt for the tools outside the list.
- Pins. Playwright MCP is pinned to `@playwright/mcp@0.0.86`, the version in the npx cache on the build machine (installed 2026-11-18), whose tool list matches this session's Playwright tools and has every browser tool above. Serena stays unpinned: the uv cache holds only git checkouts of `2.1.1.dev0` (2026-11-12 to 2026-11-24), no tags and no PyPI metadata, so no released version with discrete tools could be checked offline. Instead Serena starts with `--agent-interface tools`. In every cached checkout that flag overrides the global setting and gives the discrete tools; without it a user whose Serena config picks the REPL interface gets only `serena_repl` and `initial_instructions`, which Hivemind now denies. A project's own `.serena/project.yml` can still choose the REPL, and then the deny leaves Serena with only `initial_instructions`. If upstream drops the flag, Serena fails to start until the args change. Pinning Serena to a released version is a follow-up.

### Bash writes into any Claude folder (wave 6)

The 2026-11-21 accounts decision made every registered Claude folder count as Claude settings at parity with `~/.claude`. The Write and Edit tools did that through `claude_dirs()`, but Bash and PowerShell writes only matched the text `.claude/`, so `echo x > ~/.claude-personal/settings.json` or a write into the plugin cache under `.claude-personal` got no reason at all. `_command_rules` now also canonicalises each token of a writing command (`~`, `$HOME`, `%USERPROFILE%`, MSYS drive paths, junctions for the first tokens) and gives "It may modify <folder>, which controls Claude or Hivemind settings." when it lands inside any folder from `claude_dirs()` (the default home, `CLAUDE_CONFIG_DIR`, `HIVEMIND_CLAUDE_BASE` and every account). `trust.touches_control` is unchanged: it stays the list of Hivemind's own control files (mod mode, auto-approve, saved approvals, `accounts.json`). Making Claude folders control would turn the Approve into a hard deny in every mode for Bash only, while the Write tool and `~/.claude` keep the Approve; parity was the decision.

### Shortcuts

- No IntersectionObserver highlight on the Settings "On this page" links (D20).
- No separate blur field; the glass switch removes the blur (D21).
- Zoom is a no-op in the browser preview.
- axe runs in jsdom without the contrast, region and target-size rules; the contrast test, the spacing test and Playwright cover them.
- The contrast test does not measure opacity, so text must never be dimmed with `opacity`.
- The terminal tab close buttons rely on `display: contents` on the tablist wrapper. Current WebView2 exposes the roles; older Chromium did not. The Playwright pass checks the tablist in the accessibility tree.
- The Gelato draft cache has no byte cap. Filed in Beads.
- Playwright's Chrome was not installed during the build, so `?axe=1` was checked in jsdom only until the wave 6 pass.

### By-hand checks

In the installed app on Windows 10, after the task 23 commits.

1. NVDA on, and Settings, Accessibility, Terminal screen reader mode on. Run Flow 1 in a real workspace. Claude's output reads line by line, and F6 leaves the terminal.
2. Windows high contrast (forced colours): the rail's current item, focus rings and buttons are all visible.
3. Ctrl+= to 200 percent on your normal window. Everything is reachable, the Menu drawer works below 640 px, and the terminal text is sharp after the zoom.
4. Keyboard only for 10 minutes (Flow 2), with no mouse.
5. Gelato: open a second workspace. The Gelato section is there. After Check session, its sign-in state matches the first workspace.
6. Ask the manager to run a Gelato query. It may show Claude Code's own permission prompt, because the CLI lives under `.claude/plugins/`; that is expected. Ask it to run a commit without a draft: Hivemind's approval popup names the command. Reject it.
7. First start after the update: the Night theme notice appears once, and Use Classic switches back.
8. The Gelato checks from plan 0022, with a real Gelato account in the Work workspace:
   1. Gelato is already on: the section shows in Work and in another workspace. "Hide Gelato here" removes it from that workspace only.
   2. Skills: the three plugins with their installed versions, all On. The update panel matches `latest.json`. Browse gcw-orders and use "Show the latest": the text lands in the Ask box and goes to Claude.
   3. Overview, Sign in…: Claude starts a read-only login, the browser shows Gelato's approval, and you approve it. The Session card shows the facility, Read only and the expiry.
   4. Orders and print jobs, Refresh: the tile shows Refreshing, then the tables fill. Rows are plain text and the counts match the Gelato dashboard.
   5. Refresh all: one prompt with all four areas. Check each area.
   6. While Claude is in a turn, press Refresh: "Claude is busy…" and nothing is typed.
   7. Ask "Prepare a change to <a harmless field of a test record>": a draft appears in Drafts with the field listed. Confirm: the typed prompt names the command with every flag, and the browser approval's purpose reads "Hivemind draft <id>: commit <skill> <command>". Approve it. The outcome shows Done with a read-back. Check the change in Gelato.
   8. Make a cancel or delete draft on a test record, confirm it in the alertdialog, and decline Gelato's browser prompt: the outcome shows Declined and nothing changed.
   9. Covered by check 6 above.
   10. Discard a draft: no prompt is typed.
   11. Leave the station for 30 minutes: the tiles show Stale. Let the session expire: the Session card shows Expired.
   12. Look through `.hivemind/gelato/` by hand: no tokens or session ids in any file.
   13. Turn Autopilot on and press Refresh: "Autopilot is running…" and nothing is typed. Turn it off and press Refresh twice quickly: the second press says "Hivemind just typed into Claude…".

## 2026-11-30 Midnight is the only design (task 24)

The design source is `design-system/midnight-terminal-hivemind/` (tokens.json, Ghostty theme, component READMEs). The audit is `docs/hivemind-audit.md`.

Decisions:
- Midnight is the only design. The three Hive themes, Classic, the 36 OpenCode palettes, the theme picker, the colour-theme cache and the Glass effects switch are gone. `applyDesign(contrast)` sets `data-design="midnight"` and `data-contrast="more"`. The store migrates to version 5: version 4 dropped the theme fields (contrast theme becomes Higher contrast) and version 5 drops `glass`.
- Higher contrast mode is kept as a single switch in Settings, Appearance. It is the one deviation from tokens.json: `[data-contrast="more"]` sets `--ink-faint` and `--ink-muted` to `--ink-soft`, swaps `--edge` for `--line-strong` and sets `--line-control` to `--ink-faint`. The design has no higher-contrast state, and the accessibility work needs one.
- `--ink-faint` (#6e7075, 3.8:1) fails 4.5:1. It is allowed only for hints outside higher contrast, and the contrast test exempts only that token.
- `--line-control` is a control outline. In normal mode it is `--line-strong`, a 10 percent white hairline that fails 3:1. This follows the design, and the contrast test asserts the failure so nobody mistakes it for a bug. In higher contrast it is `--ink-faint`, which reaches 3:1.
- Fonts are local, not Google Fonts. Inter, Instrument Serif and JetBrains Mono come from the `@fontsource` packages and are bundled by Vite, because Hivemind's own code opens no non-localhost connections. The IBM Plex woff2 files and faces are deleted, and THIRD_PARTY_NOTICES.md carries the OFL notice for the three new families instead of the OpenCode and IBM Plex notices.
- The terminal reads the Ghostty palette. `--term-bg`, `--term-fg`, `--term-cursor`, `--term-cursor-text`, `--term-selection` and `--ansi-0` to `--ansi-15` are copied from `ghostty/midnight-terminal-hivemind` into the app block of `midnight.css`, and `XTermView.tsx` has no colour fallbacks of its own.

Migration of legacy token names (one pass, so no value is renamed twice):
- Spacing. `--sp-1..7` (4, 8, 12, 16, 24, 32, 48) became `--space-1`, `--space-2`, `--space-3`, `--space-4`, `--space-6`, `--space-9` and `--space-10`. Pixel-named tokens became the nearest design step, rounding ties up: 2 and 4 to `--space-1`; 6 and 8 to `--space-2`; 10 and 12 to `--space-3`; 14 and 16 to `--space-4`; 18 to `--space-5`; 22 to `--space-6`; 28 to `--space-7`; 36 to `--space-9`. The design has no 32px step, so `--sp-6` became 36px.
- Type. `--fs-caption` and `--fs-meta` to `--caption`, `--fs-label` to `--control`, `--fs-body` to `--nav`, `--fs-row` to `--body`, `--fs-section` and `--fs-drawer` to `--body-strong`, `--fs-page` to `--display-sm`. A type token is a `font` shorthand, so rules that relied on the browser's bold heading default or an inherited weight set `font-weight` after it.
- Radius. `--radius-1..9` and the old `--radius-sm` (7px) to `--radius-xs`; `--radius`, `--radius-10..12` to `--radius-sm`; `--radius-13` and `--radius-14` to `--radius-md`; `--radius-16`, `--radius-18` and the old `--radius-lg` (16px) to `--radius-lg`; `--radius-20` to `--radius-xl`. Raw radii in CSS became tokens, except `50%` and `0`.
- Colours. Every legacy alias (`--bg`, `--surface`, `--text`, `--border`, `--honey*`, `--success`, `--warning` and the rest) was replaced by the Midnight token it aliased. `--success` became `--ink-muted` and `--warning` became `--accent`, as the status table says. Glow and comb variables that were `transparent` or `none` under Midnight were replaced by those values.
- The CLAUDE.md spacing rule now names the Midnight tokens. The user approved that edit on 2026-12-01.

Left as they were: the Windows close button red (`#e81123`) in `components/shell/shell.css`, the eight avatar colours in `lib/format.ts`, and one hover drop shadow in `views/BoardView.css`, none of which has a Midnight token.


### Ghostty in the terminal panel: restty spike (2026-12-01)

The plan named restty (0.3.0, MIT, libghostty-vt in WASM with WebGPU and a WebGL2 fallback) as the in-app Ghostty engine. A spike in the dev preview ran it against the existing terminal socket in Chromium 156. It was removed afterwards and xterm stays the only engine.

What worked: output and replay, input (keys, Ctrl+C, arrows), resize through its own transport, selection and copy, OSC 8 links, the Ghostty theme file read as-is with `parseGhosttyTheme`, WebGPU (headed) and WebGL2 (headless). Its WASM is embedded in the JS chunk, and with a custom `fonts` list it makes no network calls.

Why it was not adopted:
- Box-drawing characters render with gaps and offsets and braille renders as junk. Claude Code draws its prompt box with them.
- There is no line-height option. Cell height follows the font, about 1.31 for JetBrains Mono, so the design's 1.75 can't be met.
- There is no link provider or plain-URL detection, and clicks only open http, https and mailto through `window.open`. File-path links would need an output rewriter and a pointer handler of our own.
- Scrollback is set in bytes, not lines. Cursor style comes only from DECSCUSR, and Shift+Enter needs a keydown listener.
- It adds about 2.8 MB of minified JS (738 kB gzip) and is an early-release 0.x project.

Instead the xterm engine gets the Ghostty look and behaviour (steps 6c and 6d), and native Ghostty comes through "Open in Ghostty" (step 6f), a Wintty window attached to Hivemind's PTY. Revisit restty when it draws box characters correctly and has a line-height setting.

### Ghostty dropped, xterm stays (task 24, 2026-12-01)

The user chose to keep the built-in xterm.js terminal. Steps 6e (standalone Ghostty config) and 6f (Open in Ghostty, a native Wintty window attached to the PTY) are dropped, and the 6f security review is not acted on. restty stays rejected (see the restty spike entry). A research pass (ghostty-web, wterm, restty, xterm.js) found xterm.js to be the only engine with confirmed link, mouse and selection support. Speed and mouse work on xterm is tracked separately from task 24.

## 2026-12-01 Guard gaps: MCP file writes and PermissionRequest (task 23)

Two gaps let an agent get around the Gelato confirmation and the control-file locks. A security review of the first fix found more, and they are covered here too.

MCP file writers skipped the path locks. `Policy.check` sent only Edit, Write and MultiEdit through `_check_write`, and `trust.touches_trust` and `trust.touches_control` looked only at shell and file-edit tools. A writer such as Serena's `create_text_file` or `replace_content` takes `relative_path`, so under auto-approve it could write `.hivemind/gelato/decisions/<id>.json` (a forged Gelato confirmation), the mod mode file or `.claude/settings.local.json`.

Fixes for MCP writes:
- Any `mcp__` tool that is not a read tool and whose input has `relative_path`, `file_path` or `path` runs `_check_write` on that path. The path is passed as given and the workspace root is the base, so a `~1` segment in the root and a `.` path no longer trip the Windows-trick check. Both trust checks read the same keys. In the hook, `touches_control` gets the workspace root as its base for `mcp__` tools, because Serena and Playwright resolve against the root and not the hook's cwd.
- Read tools: the Serena set counts only on a server whose name contains "serena". The Playwright set counts only for names starting with `browser_`. Any server's names starting with read_, list_, find_, get_ or search_ stay exempt. So `mcp__other__close` with a locked path is denied. `SERENA_READ_TOOLS` and `PLAYWRIGHT_READ_TOOLS` moved from `init.py` to `policy.py` and `init.py` imports them, so the hook keeps its standard-library-only imports.
- Playwright tools write files through `filename` (snapshot, screenshot, console messages, network requests, evaluate, find, pdf save, storage state). Several are in the read allow list and never prompt, and `browser_evaluate` can write JSON, so a forged Gelato confirmation was possible. A `filename` is checked for every `mcp__` tool, before the read exemption. Any result for it, including a question, becomes a plain deny, because an allow-listed tool never reaches PermissionRequest and a question would turn into an allow.
- `replace_in_files`, and any non-read MCP tool with `paths_include_glob` or `paths_exclude_glob`, works on a folder scope. It is denied when `relative_path` is empty, `.`, outside the workspace, `.hivemind`, `.claude` or inside them, or when a glob names `.hivemind` or `.claude`. Otherwise `_check_write` runs on the scope folder. Serena ignores only what `.gitignore` lists and does not read `.git/info/exclude`, so `.hivemind/` and `.claude/` are reachable in user workspaces.
- An MCP write to a task file is a plain deny ("Edit task files with Edit or hm task so Hivemind can check the workflow."). Approve would become an allow under auto-approve and skip the workflow checks.
- Reasons otherwise keep their strength: the decisions folder and the control files are denied, `.claude/` and the other protected files still ask, like Edit. Plugin-namespaced names such as `mcp__plugin_x_serena__create_text_file` are covered because only the last segment is read. Writers that name no path and no glob are not covered.
- Left as it is, by the user's choice: `.claude/settings.local.json` stays a question, not a lock, so auto-approve still allows an MCP or Edit write to it.

Auto-approve allowed an unconfirmed Gelato write through PermissionRequest. PreToolUse sends no decision for a Gelato write under auto-approve or a remembered rule, but `on_PermissionRequest` called `_approval` without the gelato flag and without running policy, so Hivemind answered allow and the write ran with no prompt.

Fixes for the Gelato write:
- `on_PermissionRequest` runs `Policy.check` first. A policy error is logged and sends no decision, so Claude Code's own prompt shows. A `HardDeny` sends no decision. A `GelatoWrite` goes to `_approval` with `gelato=True`, so auto-approve and remembered rules record the approval but send no allow.
- A confirmed command used to hit Claude Code's prompt once under auto-approve, because PreToolUse marks the confirmation `.used` and the later PermissionRequest then saw an unconfirmed write. Now, when PreToolUse has just used up a confirmation and auto-approve is on or a remembered rule matches, it sends allow ("Confirmed in Hivemind's Gelato station."). The confirmation stays single-use with no time window, and a second run of the same command is not allowed.
- Side effect: in mod mode with auto-approve on, an unconfirmed Gelato write is bypassed in PreToolUse, so no confirmation is used and no allow is sent. The write now gets Claude Code's own prompt from PermissionRequest instead of running silently.
- `on_PermissionRequest` also sends no decision for any plain-string policy reason, not only `HardDeny`. In mod mode PreToolUse skips plain denies, and PermissionRequest used to auto-allow them, so a planted Gelato decision file could be allowed. Outside mod mode PreToolUse already denies them, so nothing changes there.

Second review round:
- Short names and junctions. The scope check and the single-path check compare the first path segment on both the lexical relative path and the realpath-resolved one. A scope that resolves outside the workspace is denied. So `HIVEMI~1` or `mklink /J src\hm .hivemind` no longer reaches `.hivemind` through `replace_in_files`. For a single path, a target that resolves into `.hivemind/` or `.claude/` while its written form does not is a plain deny (`MCP_ALIAS_REASON`, or `MCP_TASK_REASON` for a task file), checked before the short-name question. A path written as `.claude/settings.local.json` keeps its existing question, like Edit, until the user decides whether to lock it.
- More path keys. `source`, `destination`, `target`, `filePath`, `pathInProject`, `file`, `directory`, `dir` and every string in a `paths` list are checked, all of them and not only the first. The Playwright read set is exempt only on a server whose name contains "playwright", the way the Serena set needs "serena". Arbitrary string values are not scanned, because needles and file content legitimately contain strings like `.hivemind/approvals`.
- `control_file` also matches `auto-approve.json` and `trusted.json` by name under any `.hivemind` folder, like `accounts.json`.
- When PreToolUse allows a confirmed Gelato command under auto-approve or a remembered rule, it writes the same `approved` event (with `auto` or `remembered`) as the other auto-allows.
- A long-form absolute path inside a workspace whose root is given in 8.3 form or behind a junction counts as written when it is lexically under either the root as given or its real path. Only a path that reaches `.hivemind` or `.claude` through a short name or link inside the root gets the alias deny.
- Remaining limit: a junction nested inside an allowed scope (for example `src/` containing a link to `.hivemind`) is not detected, because Serena walks the scope itself and Hivemind sees only the scope folder.

## 2026-12-02 Full control in Claude Code's auto and bypass modes (task 26)

The user asked for fewer guardrails: when Claude Code itself runs in auto mode, Hivemind stops blocking and steps aside.

- Full control applies to a tool call when the hook input's `permission_mode` is exactly `auto` or `bypassPermissions`. Claude Code's hooks reference (read 2026-12-02) lists the values `default`, `plan`, `acceptEdits`, `auto`, `dontAsk` and `bypassPermissions`; Manual arrives as `default`. Its examples show the field on PreToolUse, PermissionRequest, PostToolUse, UserPromptSubmit, Stop and SubagentStop, and not on SessionStart or SubagentStart. Any other value, another case, a non-string or a missing field keeps the old rules. Hivemind stores no mode: each call is judged by its own input, so a Shift+Tab mode switch counts from the next call.
- In full control the hook sends no permission decision, in PreToolUse or in PermissionRequest, and opens no Hivemind popup (the user's choice). Claude Code's own mode decides: bypass mode runs the call, auto mode's classifier and Claude Code's rules and prompts review it as they would with no hook. No policy deny, HardDeny, mod-mode lock (`trust.USER_ONLY`), control lock (`trust.CONTROL_ONLY`), GitHub or Gelato popup, `claude -p` block or permission-bypass block applies. Agents may read secrets and change auto-approve, mod mode, saved approvals, Claude accounts and other Hivemind settings, as far as Claude Code's mode lets them.
- Auto-approve and remembered approvals send no `allow` in full control, because Hivemind sends no decision there. Outside full control, auto-approve and mod mode (`hm trust on`) work as before.
- The user's Stop, Stop agent and Pause buttons still work in full control. `Policy.user_hold` returns their reason and PreToolUse denies, before any mod-mode logic (PLAN.md, "Pause and stop"). That deny is the only decision the hook sends in full control.
- Logging stays. PostToolUse still writes every call's event and Working now still gets delegate and subagent events. A call Hivemind would have blocked or sent to a popup writes a `full_control` event (Activity badge "full control", with `permission_mode`) and a `full_control` security entry with status `logged`. A PermissionRequest in full control writes the usual `attention` event, a `full_control` event with `asked: true` and the same security entry.
- A Gelato confirmation used by a call in full control is still marked `.used`, so it cannot be replayed later outside full control.
- A policy error in full control is logged to `hook-errors.log` and the call gets no decision. Outside full control a policy error still denies.
- Subagents: the Agent SDK docs say a subagent inherits `auto` or `bypassPermissions` from the main session, and the hooks reference says subagent tool events carry the common input fields. A subagent event without the field gets the old rules.
- Kept: the repo rules in CLAUDE.md and `tests/test_guardrails.py` (Hivemind's own code calls no API, imports the Agent SDK only where task 25 allows it, and opens no non-localhost connection); PostToolUse scanner warnings and hidden-character stripping; task status rules (the PostToolUse sync still reverts an invalid status edit); the MCP server's own rules.
- Task 25's chat follows the same rule: in `auto` or `bypassPermissions` its `can_use_tool` runs none of Hivemind's checks or approval rules.

## 2026-12-02 Agent SDK for the manager chat (task 25)

The user lifted the "no Agent SDK" rule for Hivemind's server, for the manager chat only.

- Hivemind's server may import `claude_agent_sdk` in one package, `src/hivemind/agent/`, and nowhere else. `tests/test_guardrails.py` fails if the name appears in any other file under `src/`, and the import is lazy so `hm serve`, the hook and the TUI never load it.
- The chat runs Claude Code through the Agent SDK on the user's Claude subscription login. Hivemind uses no API keys, sets no API key variable, never imports `anthropic` and never calls api.anthropic.com. The chat's Claude Code child gets the terminal's environment (`terms.child_env`). `hm serve` removes Hivemind's tokens and the terminal-only variables from its own environment once at startup, before any thread starts, and resolves the default account's `CLAUDE_CONFIG_DIR` there (F52: an empty value is not treated as unset; F53: the absolute default home loses the user MCP servers in `~/.claude.json`), so the SDK, which can only add variables, never has to remove one. The chat refuses to start when any inherited `ANTHROPIC_*` variable ending in `_KEY` or `_TOKEN` has a value, when `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_FOUNDRY`, `CLAUDE_CODE_USE_ANTHROPIC_AWS`, `CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD`, `CLAUDE_CODE_USE_MANTLE` or `CLAUDE_CODE_USE_GATEWAY` is set, or when a Claude settings file it reads sets such a variable or an `apiKeyHelper`, with a message that names the variable or setting and never its value (the user's choice: never be billed outside the subscription). If Claude Code still reports an API key source at start, the chat stops that process at once and refuses to send. Claude Code sends its init message only after the first prompt is written, so with an API key one request could reach the API before the chat stops it; the preflight check before connect is the real guard. It warns when a turn uses extra usage or hits a spend limit; extra usage can be billed when the organization turns it on (F57). The Claude Code child process talks to Anthropic, as it does in the terminal. Hivemind's own code still opens no non-localhost connection.
- Billing: per F1, SDK use counts against the same subscription limits as interactive use today. Anthropic announced separate metering for SDK use and then paused it, so this can change. The manager runs only in the chat, with no terminal fallback (the user's choice, 2026-12-02).
- Agents still may not run `claude -p` or `--print` outside Claude Code's auto and bypassPermissions modes (task 26). The policy blocks in `policy.py` stay.
- This supersedes Design B (above, "Design B", the transcript-tailing chat of task 16) for the manager chat. F3 (SDK sessions are hidden from Claude's picker and `--continue`) is handled by Hivemind's own chat index in `.hivemind/chat/index.json`. F6 (PermissionRequest races canUseTool) is handled by the hook sending no PermissionRequest decision for chat sessions, so `can_use_tool` is the single decider. F7 (one session in two processes loses messages) is handled by running the manager only in the chat: Hivemind Desktop never starts a manager terminal, and each workspace has one chat session (the user's choice, 2026-12-02). A `claude --resume` the user starts in a shell on the same session is not detected.
- The chat fixes its session id before the CLI starts (`session_id` for a new chat, `resume` for a known one) and writes it to `.hivemind/chat/<chat-id>.json`. Its Claude process is marked with `HIVEMIND_CHAT_ID` (12 hex). The hook treats an event as the manager session only when `HIVEMIND_CHAT_ID` is set and the event's session id equals the one in that file, so child processes that inherit the variable keep today's behaviour. For the manager session the hook writes `session.json`, not `client-session.json`, and does not label events "via zed/sdk".
- After a clean Stop, Hivemind closes the chat's Claude process and resumes the session on the next message (the user's choice, as T3 Code does). The process stays alive between turns that end on their own.
- The manager runs only in the native chat (the user's choice, 2026-12-02: "I dont want the terminal anymore I want a proper chat like T3code"). Desktop has no Chat/Terminal switch, no hand-over and no manager terminal. Every caller that typed into the manager terminal (autopilot, the Gelato station, the usage-limit continue, the composer and command bar, the Chats dialog, account switches) sends to the chat through `chat_api.manager_target`. The user's own shells stay in a terminal drawer under the chat. The server's manager-terminal code stays unused for now, because the frozen TUI does not use the server and its tests cover the PTY; deleting it is a Beads follow-up.
- Process cleanup: the chat's Claude process is placed in a Windows Job Object with kill-on-close, so quitting the desktop (which kills `hm serve` at once, `stop_server` in `desktop/src-tauri/src/lib.rs`), a crash or a hard kill also ends Claude and its tool children. A startup sweep kills a recorded `claude.exe` pid left by an earlier server. Normal closes use `shells.kill` (taskkill `/T /F`).
- Steering a running turn stops it and resumes the session with the steer text first. The CLI accepts a `priority: "next"` user message from Python but does not steer with it (F29).
- Switching a connected chat into bypassPermissions restarts its Claude process with the start option, because `set_permission_mode("bypassPermissions")` fails at runtime unless the process was launched with it (F32, F33).
- A settings `ask` rule still sends `can_use_tool` after a PreToolUse hook allow (F45). When the user already approved that call in a Hivemind card from the PreToolUse hook, the hook leaves a one-time grant under `.hivemind/chat/grants/`, keyed by the call's `tool_use_id`, tool and input, and the chat allows that call without a second card. A grant counts only when it is at most 120 s old and not dated in the future, and the chat deletes its grants on every mode change and every connect.
- In auto and bypassPermissions (task 26) the chat's `can_use_tool` runs none of Hivemind's checks or queue; when Claude Code itself asks (an ask rule still does in these modes, F34), the chat shows Claude Code's question as a plain chat card, as the terminal shows Claude Code's own prompt.
- A 429 whose text names a spend limit is reported as a spend limit and never auto-continues; `resume.classify` returns None for it by design (F58). Usage numbers come from `rate_limit_info.raw["unifiedWindows"]`, because `RateLimitInfo.utilization` is None (F57). The model chip shows `AssistantMessage.model`, because the user's model-router plugin can answer with another model than the selected one (F31).
- Pinned version: `claude-agent-sdk==0.2.189`. The wheel bundles a Claude Code binary; Hivemind passes the user's own `claude` (`paths.safe_which`) as `cli_path` when it is a real executable and falls back to the bundled one when it is a `.cmd` or `.bat` shim.

### Observed SDK facts (task 25 spike, Claude Code 2.1.334, claude-agent-sdk 0.2.189)

- F12 Capture point: wrapping `SubprocessCLITransport.read_messages` and `.write` in `claude_agent_sdk._internal.transport.subprocess_cli` logs every raw CLI frame (`out`) and every frame the SDK writes (`in`), including control requests and responses. The parser is `claude_agent_sdk._internal.message_parser.parse_message(dict)`; the fake client imports the same one. (any fixture, `basic.ndjson`)
- F13 `parse_message` returned a message object for every non-control frame in all 15 fixtures. Seen: AssistantMessage, UserMessage, StreamEvent, RateLimitEvent, ResultMessage, HookEventMessage (`hook_started`, `hook_response`), TaskStartedMessage, TaskProgressMessage, TaskNotificationMessage, TaskUpdatedMessage, and SystemMessage for `init`, `status`, `ui_status`, `session_state_changed`, `thinking_tokens`, `compact_boundary`, `background_tasks_changed`. No frame was skipped or raised. (all fixtures)
- F14 One AssistantMessage carries one content block, even when several blocks share a message id (two tool uses in one API message gave two AssistantMessage frames with the same message id). `stop_reason` is None on them. (`basic.ndjson`, `plan.ndjson`)
- F15 The final AssistantMessage for a block arrives before `content_block_stop` for that block (text at 14.229 s, stop at 14.23 s; tool_use at 4.45 s, stop at 4.478 s). (`basic.ndjson`)
- F16 `UserMessage.tool_use_result` is present in the Python SDK (message_parser reads `tool_use_result`). It is a dict for Read (`{"type": "text", "file": {...}}`), a dict with `filePath`, `oldString`, `newString`, `originalFile` and `structuredPatch` for Edit, a dict with `questions` and `answers` for AskUserQuestion, and a plain string for a failed Bash call ("Error: Exit code 1 ..."). (`basic.ndjson`)
- F17 Thinking blocks stream `thinking_delta` frames with an empty text (2 deltas) and a `signature_delta`; the final ThinkingBlock text is empty. A `system` frame with subtype `thinking_tokens` is sent while it thinks. (`plan.ndjson`, `steer.ndjson`)
- F18 Turn frame order: `session_state_changed` (running), `init`, `status` (requesting), `ui_status` (from the user's model-router plugin), `message_start`, content frames, `message_stop`, `rate_limit_event` (about once or twice per turn), tool result `user` frames, the next message, then `result`. An `init` frame is sent at the start of every turn, not only the first. `session_state_changed` carries `running`, `requires_action` (a can_use_tool is pending) and `idle`. (`basic.ndjson`, `interrupt.ndjson`)
- F19 The `result` frame has many fields beyond the SDK dataclass (`modelUsage`, `queued_turn_count`, `begun_message_ids`, `result_index`, `subagent_stats`, `ttft_ms`, `permission_denials`). `ResultMessage.model_usage` lists every model used in the turn, including the router's haiku call. (`basic.ndjson`, `interrupt.ndjson`)
- F20 `control_response` to `initialize` returns about 120 `commands`, 14 `agents`, 14 `models`, `current_permission_mode`, and `other_hook_ask_outranks_host: true`. (`model.ndjson`)
- F21 The `session_id` option is honoured for a new session: init, hook `session_id` and result `session_id` equal the option value. (`basic.ndjson`)
- F22 `resume=<sid>` keeps the same session id. The init frame and the hooks carry it, SessionStart has `source: "resume"`, and no old messages are replayed (no `isReplay` frames). (`resume.ndjson`)
- F23 The transcript lands in `<CLAUDE_CONFIG_DIR>/projects/<encoded root>/<sid>.jsonl`. The hook's `transcript_path` is that file, and `transcripts.list_session_files(root)` lists it when `CLAUDE_CONFIG_DIR` is the active account's folder (checked by a direct call after the run, because the spike's own check looked in `~/.claude`). (`resume.ndjson`)
- F24 `claude --resume <sid> -p "..."` from the same folder accepted the SDK session (exit 0, replied). The TUI was not opened by hand. (`resume.ndjson`)
- F25 Time from `connect()` to return: 1.26 to 1.65 s (2.35 s once). A reconnect with `resume` took 1.65 s. `disconnect()` took 0.54 to 0.75 s and the process was gone each time (`process_alive_after: false`). (`resume.ndjson`, `basic.ndjson`)
- F26 `interrupt()` during a tool call gives a ResultMessage with `subtype: "error_during_execution"`, `is_error: true`, `terminal_reason: "aborted_tools"`, `stop_reason: "tool_use"`, `result: null`. The result arrived 0.03 to 0.24 s after the call. The process stays alive until `disconnect()`. (`interrupt.ndjson`)
- F27 `interrupt()` while `can_use_tool` is pending: the CLI sends a `control_cancel_request` frame, the SDK cancels the callback task (fixture row `cancelled: true`), the ResultMessage comes 0.03 s later, and `permission_denials` lists the pending tool. State goes `requires_action`, `running`, `idle`. The tool result text is "The user doesn't want to proceed with this tool use." (`interrupt.ndjson`)
- F28 The user's Bash rules block a standalone `sleep 30` ("Blocked: standalone sleep 30 ..."), so the model retried with `run_in_background: true` (a `task_started` frame with `task_type: "local_bash"` and a `background_tasks_changed` frame). The first interrupt variant therefore did not interrupt a foreground long Bash call. (`interrupt.ndjson`)
- F29 A user message sent through `query(async iterable)` with `"priority": "next"` is written as is and the CLI raises no error, but it does not steer. Both variants (with and without the field) let the running turn finish (all 60 lines), then answer the second message in a second turn (`queued_turn_count` 0 in both). (`steer.ndjson`)
- F30 `set_model("haiku")` and `set_model("opus")` are accepted between turns in 0.01 s. The control response returns the resolved id (`claude-haiku-5-5`, `claude-opus-5-5`), a replayed UserMessage (`isReplay: true`, `local_command_run: {"command": "model"}`) says "Set model to `opus (claude-opus-5-5)`", and the next `init` shows that model. (`model.ndjson`)
- F31 The model a message used can differ from the selected one. With opus selected (by `set_model` and by `model="opus"` on a resumed client) `init.model` says `claude-opus-5-5`, but the `ui_status` frame (plugin `model-router`, text "Answered by haiku (simple question)") precedes `message_start` with `model: "claude-haiku-5-5"`. The router is the user's plugin. Use `AssistantMessage.model` for what answered. (`model.ndjson`)
- F32 `set_permission_mode("acceptEdits")` and `("auto")` work at runtime (a `status` frame carries `permissionMode`, the next `init` shows it). `set_permission_mode("bypassPermissions")` at runtime raises "Cannot set permission mode to bypassPermissions because the session was not launched with --dangerously-skip-permissions". (`mode.ndjson`)
- F33 `permission_mode="auto"` and `permission_mode="bypassPermissions"` as options on a resumed client work with no extra flag (the SDK passes `--permission-mode <mode>`); `init.permissionMode` shows each. (`mode.ndjson`)
- F34 In `acceptEdits`, `auto` and `bypassPermissions` a settings `ask` rule still sends `can_use_tool` (`decision_reason_type: "rule"`, `decision_reason_rule_source: "localSettings"`). A tool that the auto classifier itself refuses was not tried. (`mode.ndjson`)
- F35 The hook input `permission_mode` is `default`, `acceptEdits`, `auto` or `bypassPermissions`, matching the current mode, for PreToolUse and PermissionRequest. (`mode.ndjson`)
- F36 `/context` is handled locally: one AssistantMessage with the markdown text, no stream events, and a ResultMessage with `num_turns: 0` and the same text as `result`. (`slash.ndjson`)
- F37 A custom command from the workspace's `.claude/commands/` (`/ping`) runs as a normal model turn (`num_turns: 1`). (`slash.ndjson`)
- F38 `/compact` takes about 9 s. Frames: `status` compacting, `status` null, `init`, `system` `compact_boundary` (`compact_metadata`: trigger, pre_tokens, post_tokens, duration_ms, preserved_segment), a synthetic UserMessage with the summary, a replayed UserMessage with `local_command_run: {"command": "compact"}`, then a ResultMessage with `result: ""` and `num_turns: 0`. The PreCompact hook fires. (`slash.ndjson`)
- F39 With the Agent tool: nested frames carry `parent_tool_use_id` equal to the Agent tool_use id. Frames: `task_started` (raw has `subagent_type`, `prompt`, `task_type: "local_agent"`), `task_progress`, `task_updated`, `task_notification` (summary, usage, output_file). The final `result` has `subagent_stats.by_type`. (`subagent.ndjson`)
- F40 The subagent's `can_use_tool` control request and `ToolPermissionContext` carry `agent_id`, equal to the SubagentStart hook's `agent_id`, to the `task_id` of `task_started`, and to the `agent_id` in the PreToolUse and PermissionRequest hook input. The hook's `agent_type` is `intern`. (`subagent.ndjson`)
- F41 The SDK's TaskStartedMessage object has `task_id`, `description`, `task_type` and `tool_use_id`, but not `subagent_type` or `prompt`; those stay in the raw frame. (`subagent.ndjson`)
- F42 AskUserQuestion reaches `can_use_tool` with `input.questions`. `PermissionResultAllow(updated_input={**input, "answers": {"<question text>": "<label>"}})` was accepted and the tool result reads `Your questions have been answered: "<question>"="<label>"`. The context has only `tool_use_id` and `display_name`. (`basic.ndjson`)
- F43 In `default` mode Edit and Bash on a project file reach `can_use_tool`. The Bash context has `decision_reason: "This command requires approval"` and the raw request has `permission_suggestions` (`addRules`, destination `localSettings`); the Edit context has `decision_reason: null`. (`basic.ndjson`, `hooks.ndjson`)
- F44 Plan mode: the plan file is written under `<CLAUDE_CONFIG_DIR>/plans/` and its Write goes through `can_use_tool`, but `blocked_path` names `~/.claude/plans/...` (default home) while `input.file_path` names `.claude-work/plans/...`. ExitPlanMode input has `plan`. A deny with `interrupt: false` and a message makes the model edit the plan and call ExitPlanMode again; after three denials it stops with a text reply. `permission_denials` lists each denied ExitPlanMode and the result is `success`, `terminal_reason: "completed"`. (`plan.ndjson`)
- F45 A PreToolUse hook that returns `permissionDecision: "allow"` does not stop `can_use_tool` when a settings `ask` rule matches the call (command `echo ask-rule-allow`). The control request has `decision_reason_type: "rule"` and `decision_reason_rule_source: "localSettings"`, and the SDK's `ToolPermissionContext.decision_reason` is None for it (the rule fields exist only in the raw frame). (`askrule.ndjson`)
- F46 These fire with `CLAUDE_CODE_ENTRYPOINT=sdk-py` and the session id of the init frame: SessionStart, UserPromptSubmit, PreToolUse, PermissionRequest, PostToolUse, Stop, SubagentStart, SubagentStop, PreCompact, SessionEnd (on disconnect) and StopFailure (`error: "rate_limit"`, `last_assistant_message`). (`hooks.ndjson`, `ratelimit.ndjson`, `subagent.ndjson`, `slash.ndjson`)
- F47 Order for one tool call: the PreToolUse hook, then the `can_use_tool` control request (about 0.1 s later), then the PermissionRequest hook (0.13 to 0.15 s after the request, while the callback answers), then PostToolUse. (`hooks.ndjson`, `askrule.ndjson`)
- F48 The UserPromptSubmit routing note reaches the model: asked to quote the `[Hivemind routing]` line, it did. (`hooks.ndjson`)
- F49 A Bash child sees `HIVEMIND_CHAT_ID` (`CHATID=<id>`), and so does the hook process. Today's Hivemind hook labels these events `client: "zed/sdk"` and writes `client-session.json`. (`hooks.ndjson`)
- F50 `CLAUDE.local.md` loads with `setting_sources=["user", "project", "local"]`: asked for the first `##` line of it, the model quoted `## Hivemind manager`. A first question for "the first heading" returned `# Git` from the user's global file. (`memory.ndjson`)
- F51 `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `HIVEMIND_TOKEN` and `HIVEMIND_SERVER_TOKEN` sent as empty strings are empty in the Bash child, `init.apiKeySource` is `none`, and the login works (variant D). An empty credential variable acts as unset. (`env.ndjson`)
- F52 `CLAUDE_CONFIG_DIR=""` is not treated as unset: the CLI answered "Not logged in", started with 1 MCP server and 5 plugins, and wrote `plugins`, `projects`, `session-env` and `sessions` folders into the cwd (a relative path). (`env.ndjson`, variant A_empty)
- F53 `CLAUDE_CONFIG_DIR=<absolute default home>` (variant B) keeps the default login (the model call reached the account and returned its spend-limit text) but the user MCP servers from `~/.claude.json` do not load: the `hivemind` server is missing (22 servers against 23 with the variable unset, variant C). (`env.ndjson`)
- F54 An absolute `CLAUDE_CONFIG_DIR` for another account (variant D, `.claude-work`) works: login, that account's MCP servers (24) and its transcripts folder. (`env.ndjson`)
- F55 Run A (no Job Object): after `taskkill /F /PID <python child>` (no `/T`), `claude.exe` was still alive 5 s later together with both processes of the running `python -c "import time; time.sleep(120)"` Bash child (launcher and interpreter). (`orphan.ndjson`)
- F56 Run B (CLI pid assigned to a kill-on-close Job Object right after connect): after the same kill, `claude.exe` and both sleeper processes were gone within 5 s. (`orphan.ndjson`)
- F57 `RateLimitEvent.rate_limit_info` raw keys: `status`, `resetsAt`, `rateLimitType`, `overageStatus`, `overageDisabledReason`, `isUsingOverage`, `unifiedWindows` (`five_hour` and `seven_day`, each with `utilization` 0..1, `resetsAt`, `status`, and `surpassedThreshold` when rejected). The SDK's `RateLimitInfo.utilization` is None because there is no top-level `utilization`; the values are in `raw["unifiedWindows"]`. (`basic.ndjson`, `ratelimit.ndjson`)
- F58 A real 429 occurred on the default account (org spend limit). It gave a `rate_limit_event` with `status: "rejected"`, an AssistantMessage with `error: "rate_limit"`, `model: "<synthetic>"` and the limit text, then a ResultMessage with `subtype: "success"`, `is_error: true`, `api_error_status: 429`, `terminal_reason: "api_error"`, `stop_reason: "stop_sequence"` and `result` equal to the text: "You've hit your org's monthly spend limit ... your 5-hour limit resets 5:10pm (America/Toronto)". The StopFailure hook got the same text. `resume.classify` returns None for this text (it matches `SPEND_RE`). The fixture is real, not synthetic. (`ratelimit.ndjson`)

Not observed in the spike: a tool the auto classifier refuses itself; whether a background Bash child survives an interrupt alone (the chat always drops the process after a Stop, which ends it); `claude --resume` of an SDK session in the TUI by hand; the cost of the SDK's `claude -v` check alone; resume across an account switch.

## 2026-12-02 More MCP control for Claude

Requested by the user: Claude should have full control over Hivemind through the MCP server. The AskUserQuestion prompt for the scope couldn't be shown in the chat (approvals in the chat are slice 4 of task 25), so the recommended scope was built: every control that isn't a guardrail.

- New tools: `worker_roles`, `list_workers`, `spawn_worker`, `retire_worker`, `task_comments`, `reply_comment`, `resolve_comment`, `note_agent`, `backlog`, `backlog_create`, `backlog_update` and `chat_history`. Each reuses the code behind the matching command (`workers.spawn` and `retire`, `actions.add_comment` and `resolve_comment` with author `claude`, `beads.create` and `set_status`, `chatfile.load`), so the rules are the same.
- `hm watch note`'s checks (agent name, length, injection scanner with a `security.jsonl` entry, duplicates) moved from `cli.py` into `watch.manager_note`, which the CLI and `note_agent` share.
- The seven new write tools join `WRITE_TOOLS` and `policy.HIVEMIND_MCP_WRITES`, so the hook refuses them for agents other than the manager. A test keeps the two sets equal.
- `mcp__hivemind` is added to the tool allow rules, so Claude Code doesn't prompt for Hivemind's own tools. The server-side rules and the hook still apply.
- Kept user-only, with no MCP tool: answering approvals, auto-approve and saved rules, approving tasks and plans, marking done, mod mode, Claude accounts, Gelato confirm and delete, `team.yaml` edits, the manager model, and resuming a paused workspace or agent.
- Not added: sending into the manager chat or driving Desktop views. Both go through `hm serve`, which needs the bearer token that only Desktop and the server hold, and the MCP server must not get it.


## 2026-12-02 Headings use Inter, not Instrument Serif

Requested by the user: the heading font didn't look good. The `display` family in `tokens.json` and `midnight.css` is now the Inter stack at weight 600, and the display sizes shrink to suit a sans face (display-xl 44px, display-lg 30px, stat 32px, display-md 24px, display-sm 18px). `fonts.css` no longer imports Instrument Serif, so the face isn't bundled. The `@fontsource/instrument-serif` package stays in `desktop/package.json` and the lockfile until the user OKs removing it, because changing dependencies is user-only; its THIRD_PARTY_NOTICES entry goes with it.


## 2026-12-03 Account switching moves the manager chats

Reported by the user: switching accounts didn't work. The switch route still restarted manager terminals, which Desktop no longer starts since the manager became a chat, so every chat kept running on the old account. `POST /api/accounts/switch` now calls `ChatManager.switch_account` for each chat in the server, on the server loop with a 40 second wait (`SWITCH_WAIT_S`, longer than the worst stop path of interrupt, drop wait and kill). It stops a running turn and the Claude process and sets the chat's account and `CLAUDE_CONFIG_DIR`. The next message resumes the same session id on the new account, which works because the `projects` folder is linked across accounts. `switch_account` returns False for a chat closed in the meantime, and the route skips it. A missing account folder or the timeout lands in `failed`. `GET /api/accounts` (running rows and usage), rename and remove read the chats too. `restarted` entries are `{workspace, chat_id}`, and Desktop no longer attaches a terminal after a switch. Tests: `tests/test_server_accounts.py`, including `test_the_next_message_resumes_the_same_chat_on_the_new_account`.


## 2026-12-03 Chat index keeps no transcript path (task 25 S6.5)

Resume across accounts reads the transcript through the shared `projects` folder (the accounts link it), so the chat index never needed a `transcript_path`. The field was never written with a value and never read, and `last_ts` from `chatfile.load` had no reader either. Both are gone: `chatfile.index_put` takes no path, `chatfile.load` returns `(items, order)`, and `ChatManager._transcript_path` looks only at `.hivemind/session.json` and the account's project folder. The S6.7 hand check confirms a chat resumes on another account.

## 2026-12-03 Chat record, busy check and resume send after the final review (task 25 S7.7)

- `.hivemind/chat/<chat-id>.json` no longer has `transcript_path` (PLAN.md 6.2b updated). This replaces the 2026-11-23 note that kept the field.
- `terms.chat_busy` is gone. `app_api._busy` reads the chat's in-memory state, which is the same value the record's `busy` field is written from.
- The usage-limit resumer's Esc step is `await chat.stop()` for the chat (stops a running turn, no-op when idle) and it sends through `chat.send_or_queue`, so a `ChatError` counts as not sent (the resumer's send procedure in PLAN.md is updated).
- The index stat is read `EVENT_WAIT_S` after a turn ends, so transcript lines the CLI writes just after the result are included, and the write is skipped if the chat changed meanwhile. Writes to the plans folder are auto-allowed only when the CLI reports plan mode. New chat and resume cancel an armed auto-resume only after the reset succeeds.


## 2026-12-03 Chat model state keeps the alias (task 25 S5.1)

Plan S5.1 says the `set_model` control response carries the resolved model id into state `model` (F30). The installed SDK's `ClaudeSDKClient.set_model` returns `None`, so Hivemind never sees that id. State `model` holds the value the user picked (an alias or an id). The resolved id still reaches the UI as `answered_model`, from the next init frame.

## 2026-12-04 Midnight chat redesign (task 28)

The manager chat screen follows the Midnight chat spec. Every feature and data route stays; the presentation and some controls moved.

Layout and parts
- The chat is flush with the page. The old right-hand Home column is one session panel (`views/HomeColumn.tsx`, 320px) with Approvals, Team, Plan, Notes, Shells and Changed files. A header button (`chat-panel-toggle`, `aria-pressed`) shows or hides it. The choice is saved as `sessionPanel` in the app store and the collapsed panel is `inert`.
- The header is one row: serif title, a subtitle with the status dot and word, workspace, branch and queued count, then the context ring, the model chip, Chats, New chat, the panel toggle and the More menu.
- A tablist of agents (`AgentSwitcher`) sits above the thread. It lists the manager and the subagents started since the last user message, plus any that are working or waiting and the picked one. The Team section uses the same list and the same selection store (`chat/pick.ts`). `AgentsStrip` is deleted.
- The composer has icon buttons for Attach, `@` and `/`, a mode chip that opens a wheel (a radiogroup, Escape returns focus to the chip), and a Send circle that becomes Stop plus "esc to interrupt" while Claude works. While busy, the Send circle opens the same Steer and Queue menu as before.
- Tool calls group into one "Used N tools" card per run. Approvals are inline cards, and an answered or withdrawn request is a one-line receipt. Diffs show 12 lines with "Show all N lines". A PR card appears under a successful `gh pr create`.

Where moved features went (the More menu unless noted)
- Show changes and Hide changes (was the Changes button), Show shells (N) and Hide shells (was the Shells button), Panel on the right and Panel at the bottom, Maximize panel and Hide panel (docked only), plus Rename chat and Restart Claude.
- The status badge and queued count are in the subtitle. The context meter, the usage rows (5h, week, resets, effort, cost, age) and the details toggle are in the context ring popover (`role="dialog"`, name "Usage"); the details toggle is gone because the popover is the details. The usage-limit resume chip is in `BannerStack`.
- The model picker is the header chip. The permission mode is the composer chip and wheel.
- Notes, Shells, Agents and workspace approvals live in the session panel. The plan shows in the panel's Plan section when the panel is open in the wide chat view, and above the composer otherwise.

Choices
- `--font-serif` ("Instrument Serif", Georgia) and the `title-serif` style were added for the session title. `--font-display` stays Inter, because Instrument Serif has only weight 400 and the display styles are 500 to 600, so a global switch would fake bold and change every screen's title.
- `--ink-muted` stays #93959a. The planned #8a8c91 failed 4.5:1 on the selected sidebar row (4.38) and the active note (4.05). A new `--ink-dim` (#8a8c91, `--ink-soft` under higher contrast) is the muted text inside the chat, and muted text never sits on `bg-avatar`.
- A picked subagent shows only its own thread and is read-only: the composer is disabled with a note and a Back to Manager button, so a message is never relayed to the manager by accident.
- Approval receipts have no Undo (the user's decision for this task).
- The PR card is built only from a `gh pr create` Bash result that contains a GitHub PR URL. Title, base and head come from `--title`, `--base` and `--head` in the command, and no +N and -N counts show because no data exists for them.
- Chat motion uses only the motion tokens. The thread fade timer is skipped when `data-motion="reduce"` is set. `chata11y.test.tsx` now fails on a raw duration or cubic-bezier in the chat styles instead of banning animation.
- The preview harness takes `?scene=long|tools-error|approval|subagents` and `&panel=closed`. The default streamed chat is unchanged without them.
- The manager chat starts in Auto permission mode each time Hivemind starts (the user's request). `ChatSession.mode` begins as `auto`, so Claude Code makes its own permission decisions and the hook sends none. The stream-status sync still never moves the chat out of or into a full-control mode, so while the chat is in Auto a mode Claude enters itself (EnterPlanMode) is not shown in the chip. Adopting plan from Auto would mean adopting Auto back after ExitPlanMode, which is the escalation the sync rule forbids, and the mismatch it leaves is the stricter direction. Switching to another mode in the composer lasts until Hivemind restarts; a new chat in the same run keeps the current mode.

## 2026-12-08 Routing tuned on real messages

- 637 real manager messages were scored with the old classifier. The common misroutes: status questions that mention "plan", "security" or "entire" went to moderate or complex; "continue rest of task 25", "go with the plan" and Autopilot's "Approved: ... Go with the recommended option." were not seen as continuations; wishes ("I want to be able to...", "give me an option to...") and check requests ("run a check on why...", "look into...") scored as simple; "do all 5 changes" scored as a one-line edit; opinion questions ("what's better, X or Y?") were treated as lookups; "token" and "session" counted as auth work; "restart it" and "commit and push" scored as moderate.
- Changes in `routing.py`: "plan" counts as planning only as a verb or "make a plan"; "security" only with review, audit, issue and similar words; auth only for access, refresh or session tokens and session handling. New signals: feature wishes count as a change request, check and research requests add 2, item counts add 2 (3 for ten or more), judgment questions add 2. Short status questions and count questions are capped at simple, routine commands (commit, push, restart, run an update) drop 2 when nothing else is asked, and stop or pause commands score 0. A message is a continuation when a sentence starts with continue, finish, go ahead, go with the plan, start building or I approve, and no other part asks for new work; verbs after "don't" are ignored.
- The real messages are a fourth test set (`REAL`, 27 prompts, and `CONTINUE`, 8 prompts); all route as labeled, and the old 90 still pass.
