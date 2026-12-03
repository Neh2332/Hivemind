# Developing Hivemind

These rules keep changes from breaking Hivemind or the machine it runs on. The repo `CLAUDE.md` points here; agents working on Hivemind follow them too.

## Before you change anything

- Read `PLAN.md` (the design and the milestone you are on) and `docs/decisions.md` (every deviation and verified Claude Code fact). If the change contradicts either, update them first.
- Run `uv run hm-dev check` once so you know the tree was green before you started.

## Every change

- Comes with tests at the right layer (see `docs/TESTING.md`): a unit or pilot test for behavior, a snapshot for anything visible, an attack test for anything an agent can reach, a budget for anything on a hot path.
- Passes `uv run hm-dev check` (add `--tui` for frozen terminal app changes and `--all` for the real-terminal E2E tests).
- Adds a dated entry to `docs/decisions.md` when it changes behavior, a file format, a default or a Claude Code assumption. Write what was decided and why.
- Updates `README.md` when a user would notice it.

## Safety rules (tests enforce these)

- Hivemind calls no API and runs Claude only as the user's own Claude Code: the manager chat through the Claude Agent SDK, which only `src/hivemind/agent/` may import. Its own code opens no connection except to localhost. User-triggered `git` and `gh` are the user's programs, run only on a click.
- Start programs by absolute path from `paths.safe_which()`; run git only through `gitexclude.git_argv()` (it turns off fsmonitor, pagers, external diff and repo-local filter drivers). Never `shell=True`, `os.system`, `eval` or `exec`.
- Anything an agent can make Hivemind do goes through `policy.py` and gets an attack test. Hard blocks are for things only the user may do (approvals, marking done); everything else that is risky is an Approve popup that shows the exact command or content.
- The approval queue lives in `~/.hivemind/approvals/`. Nothing inside a workspace may decide an approval.
- Hivemind's files never show up in the user's git: settings in `.claude/settings.local.json`, the manager section in `CLAUDE.local.md`, everything listed in `.git/info/exclude`. Never write `.gitignore`, `.gitattributes`, `CLAUDE.md` or `.claude/settings.json`.
- Hook code (`hook.py`, `policy.py`, `scan.py`, `workflow.py`, `approvals.py`) uses the standard library only, always exits 0, and stays under 150 ms per call.
- Paths on Windows: compare with `os.path.normcase`, resolve with `realpath` (junctions, 8.3 names), refuse UNC paths before touching them.
- Write files atomically (`store.files.write_text`) and read them tolerant of a BOM and of locks.

## UI rules

- Every key has a button, menu item or palette command, and every button names its key in the tooltip. The whole app works with the mouse alone except typing into the Claude chat.
- Status is a word plus a symbol, never color alone. `--plain` and `NO_COLOR` must still make sense.
- Never block the UI thread for more than 50 ms: file loads over a few milliseconds, git and network calls go to a thread worker.
- No polling faster than once a second. React to file changes (`watchfiles`) and refresh only the panes the change affects; hidden panes refresh when shown.
- Update widgets in place instead of removing and remounting lists; remounting loses focus and keys typed during the rebuild.
- Cache derived data keyed by `WorkspaceState.version` (see `agent_statuses`).
- Do not name methods on Textual widgets with names Textual already uses (for example `_render`).
- No inline code comments.

## Workflow

1. Pick the next item of the current milestone in `PLAN.md`.
2. Write the failing test, then the code.
3. `uv run hm-dev check`; for frozen terminal app changes also `--tui` (and `--all` for the real-terminal E2E tests), then review the snapshot report.
4. Record the decision, update the README if needed.
5. Commit with a message that says what changed and why.
