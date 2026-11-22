# Testing Hivemind

Run everything that matters before a change lands:

```
uv run hm-dev check          # lint, unit, security, server, performance budgets
uv run hm-dev check --tui    # the same plus the frozen terminal app's tests, snapshots and budgets
uv run hm-dev check --all    # the same plus real-terminal E2E tests
uv run hm-dev snapshots      # review and approve changed screenshots (frozen TUI)
```

Plain `uv run pytest` skips both e2e and tui tests.

`hm-dev check` unsets `NO_COLOR` for the run. Claude Code's shell sets it, and it forces the monochrome theme, which fails the theme and snapshot tests.

## The layers

| Layer | Where | What it catches | Speed |
|---|---|---|---|
| Unit and store | `tests/test_store.py`, `test_generator.py`, `test_init.py`, `test_gitops_memory.py` | File formats, generators, init idempotence | seconds |
| Policy and security | `tests/test_hook_policy.py`, `test_security.py`, `test_guardrails.py` | Escalation routes a prompt-injected agent could use, secrets, network, git hijacks | seconds |
| Watcher | `tests/test_watch.py`, `test_watch_hook.py`, `test_server_watch.py`, `desktop/src/test/watcher.test.tsx` | Watcher rules and note delivery through real hook calls, the watch routes and the Team view switch | seconds |
| MCP and integrations | `tests/test_mcpserver.py`, `test_connect.py` | MCP protocol, workspace isolation, Zed and Claude config editing | seconds |
| UI flows (pilot), frozen TUI, runs with `--tui` | `tests/test_tui.py`, `test_workspaces_ui.py`, `test_git_pane.py`, `test_terminal_render.py` | Clicks, keys, dialogs, focus, state changes | ~1 min |
| Visual snapshots, frozen TUI, runs with `--tui` | `tests/snapshots/` | Layout, wrapping, colors and themes at 80x24, 120x36 and 200x60 | ~1 min |
| Performance budgets | `tests/perf/` | Slow loads, uncached work, refreshes that grow with data | ~30 s |
| Performance budgets (TUI), frozen TUI, runs with `--tui` | `tests/perf/` tests marked `tui` | Dashboard opening, tab switching and other terminal app paths | ~10 s |
| Real terminal (E2E) | `tests/e2e/` | Key encoding, mouse events, Unicode width, real timing, the installed `hm` | ~1 min |

## Frozen TUI

The terminal app is frozen: it still runs, gets no new features, and Hivemind Desktop is the supported UI. Its tests carry the `tui` marker. `tests/conftest.py` applies it by path to `test_tui.py`, `test_workspaces_ui.py`, `test_git_pane.py`, `test_terminal.py`, `test_terminal_render.py`, `test_mouse_audit.py` and everything under `tests/snapshots/`. Tests in mixed files, such as the TUI budgets in `tests/perf/test_budgets.py`, use the decorator `@pytest.mark.tui`.

- `pyproject.toml` sets `addopts = "-m 'not e2e and not tui'"`, so plain `uv run pytest` skips them.
- `uv run pytest -m tui` runs only the frozen TUI tests. `uv run hm-dev check --tui` runs them as extra steps: the frozen TUI tests, the visual snapshots and the TUI performance budgets.
- Pilot tests wait with `wait_for(pilot, cond)` and `click_ready(pilot, selector)` from `tests/conftest.py`. `wait_for` polls a condition until it holds or a timeout raises `AssertionError`. `click_ready` waits until the widget is shown and has a size, then clicks it. Use them instead of a fixed sleep or a click on a widget that has not been laid out yet.

## Pilot tests

Textual's pilot drives the app in memory. Use `app.run_test(size=(cols, rows))`, then `pilot.click("#id")`, `pilot.press("ctrl+s")` and `pilot.pause()`. Wait for a condition instead of sleeping a fixed time; `tests/test_workspaces_ui.py` has a `settle()` helper for that. The autouse fixture in `tests/conftest.py` points `HIVEMIND_HOME`, the workspaces root and `CLAUDE_CONFIG_DIR` at a temp folder and turns off chat autostart, so tests never touch your real setup or start Claude.

## Visual snapshots

Snapshot tests render a screen to SVG and compare it with the approved file in `tests/snapshots/__snapshots__/`. When a change is intended:

1. Run `uv run hm-dev snapshots`. It opens the report of every changed screen with the old and new images side by side.
2. Look at each one. Approve with `uv run hm-dev snapshots --update`.
3. Commit the new SVGs with the code change.

Snapshots must be deterministic: use the fixed-time workspace fixture, set `HIVEMIND_REDUCED_MOTION=1`, and avoid anything that shows "seconds ago".

## Performance budgets

`tests/perf/test_budgets.py` builds a large workspace (30,000 events, 200 tasks, 200 messages) and fails when a hot path goes over its budget: loading a workspace, agent statuses (cached), one task change, the Lobby refresh, a policy check, a hook round trip, opening the dashboard and switching tabs. On a slow CI machine set `HIVEMIND_PERF_SLACK=2` to double every budget. Never raise a budget to make a test pass; find what got slower.

## Real-terminal E2E

`tests/e2e/harness.py` runs the installed `hm` inside a pseudo-terminal (ConPTY on Windows), reads the screen with the same emulator the chat panel uses, and sends real key sequences and SGR mouse clicks. `TermDriver.step()` times every action. The tests check that each key redraws within 400 ms, that a workspace opens within 3 s, and that the whole flow works with the mouse alone. They need `hm` on PATH (`uv tool install --editable .`) and are skipped by plain `pytest`; run them with `hm-dev check --all` or `pytest -m e2e`.

`test_git_sync_flow` drives the Git tab with the mouse while plain `git` changes files, branches and commits from outside, and checks the UI follows within seconds and that a commit made in the UI is real (`git log`).

## Mouse and accessibility audit

`tests/test_mouse_audit.py` holds `CLICK`: for every key binding in `tui/`, the button, menu item or palette command that does the same thing. Adding a key without an entry fails the test. For buttons it runs the key's action and clicks the button with the target method replaced by a counter, so both must reach the same code. It also checks right-click menus on every list, that every tab is one or two clicks away, WCAG AA text contrast in every theme, visible focus in every theme and in `--plain`, that dialogs take focus, and that Tab never gets stuck.

## Routing corpus

`tests/test_routing.py` holds 90 labeled prompts in three sets (tuning, held out, written later). The classifier must stay at or above 95% and must never send a complex prompt to Haiku. When you change a weight, add the prompts that motivated it and keep the old ones; worst-case inputs (`test_classifier_cannot_be_stalled`) must stay under 1.5 s.

## External programs

Tests never reach GitHub or Claude. `conftest.py` points `HIVEMIND_GH` at `tests/fixtures/fake_gh.py`, which answers `gh` calls with canned JSON and logs every call (`FAKE_GH_LOG`), and `claude` is replaced by an echo program. Test runner and shell tests run `sys.executable`.

## Security tests

`tests/test_security.py` attacks Hivemind the way a prompt-injected agent or a planted file would. Every new route an agent can reach (a tool, an `hm` subcommand, an MCP tool, a file Hivemind reads) needs an attack test there: what the attacker sends, and the decision Hivemind must make. Add false-positive tests too (`test_normal_commands_still_run`), so the policy never blocks normal work.

## Watcher tests

The watcher (task 1, 2026-11-11) is tested at every layer. Hook tests send the same JSON Claude Code sends, through `run_hook` in `tests/conftest.py`, which runs `hivemind-hook` as a subprocess in a temp workspace and returns the exit code, output and time.

- `tests/test_watch.py` (73 tests): each rule (R1 `repeat_fail`, R2 `edit_loop`, R3 `out_of_scope`, R5 `shell_exit`) firing and not firing, fingerprints, the per-rule, per-agent, inbox and expiry limits, claiming a note exactly once when two hooks race, a claimed old note surviving another hook's stale-claim sweep, the 2-note and 1,500-character delivery cap, `SUBAGENT_DELIVERY`, the `hm watch` commands (including the scan on `note`, and that the CLI has no `on` or `off`), `watch.set_enabled`, parsing the watcher helper's `NOTE` lines (targets, line limits, flagged text), and the note header naming its sources.
- `tests/test_watch_hook.py` (17): delivery end to end through the hook: PostToolUse and PostToolUseFailure output, UserPromptSubmit with and without routing notes, SubagentStart, SubagentStop clean-up, and the watcher turned off.
- `tests/test_server_watch.py` (13): `GET watch/notes` (agent filter, limit, the note fields, old log lines that still carry wave fields), the `POST watch/enabled` switch (strict boolean body, the `HIVEMIND_NO_WATCH` override, unknown workspace, token required), the `watch` hub topic and the files the hub ignores.
- `tests/test_hook_policy.py`: `handback_text` finds a subagent's last report through its own transcript or the main transcript path, and returns nothing for a pending tool call or a missing file.
- `tests/test_security.py`: the locked folders under every path spelling, the `.hivemind` cd rule, the no-edit review worker, the hook-run rule, which tiers may run each `hm watch` command, the plain-text rule for notes, shell-wrapped and encoded commands, Bash and PowerShell escapes, abbreviated flags, `Start-Process` with `hm`, writes into `.hivemind` itself, short names, globs and variables in locked paths, the user-only actions missing from the CLI, `hm` rules that skip `--` and global options, and line continuations and `/.` segments in locked paths, with false-positive tests for commands that must keep working.
- `tests/test_generator.py`: the generated `watcher` helper (and that a team agent named `watcher` replaces it) and the Watcher part of the manager section. `tests/test_workers.py`: the Code Reviewer role and old worker manifests that still carry `wave` and `unit` fields.
- `tests/test_guardrails.py`: hook modules, `watch.py` included, import only the standard library, and the watch modules never contain the word "socket".
- `tests/perf/test_budgets.py`: the watcher adds under 2 ms to a read-only call and under 8 ms to a command, and a hook round trip stays under 400 ms with the watcher adding under 10 ms.
- `desktop/src/test/watcher.test.tsx`: the watcher switch (word and symbol, confirm before off, no confirm for on, the request body, the palette command).

Read access to Hivemind's state (task 3, 2026-11-11) is tested in the same files:

- `tests/test_security.py`: every agent kind (manager, dev, dev-deep, intern, a worker and the no-edit review worker) can read the locked folders from Bash (about 35 forms: `2>&1`, `2>/dev/null`, `| Out-Null`, `;`, `&&` and `||` chains, pipelines, absolute and backslash paths, `cd "<workspace>" &&`) and from PowerShell (17 forms), and through Read, Grep and Glob. Readers whose output goes into a locked folder (`>`, `>>`, `>&file`, `Out-File`, `tee`, `Set-Content`) are still denied. `run_hook` checks the manager's exact command and `echo x > .hivemind/watch/config.json` end to end. The plain-text tests cover `--brief`, `--note`, `--reason`, `--goal` and `--criteria` values that name locked folders, `hm worker spawn` staying manager-only, and 15 ways to hide a write behind a quoted value.
- `tests/test_mcpserver.py`: the `watch_notes` tool lists notes, rejects bad agent names, is marked read-only, stays inside its workspace and writes no files, and the `waves` tool is gone.

## Review comment tests

Review comments on tasks (task 12, 2026-11-13) are tested at four layers.

- `tests/test_reviews.py` (51): `reviews.py` and `actions.submit_review`. Round trips and the file shape, id and `seq` handling (no reuse after a delete, a stale `seq`, one counter for comments and reviews), every validation message, replies, resolve and unresolve, `submit`, a tolerant read of corrupt files, concurrent adds from threads and from a second process, a busy `reviews` lock, `diff_lines` against modified, multi-hunk, deleted and untracked files, the Outdated check in working-tree and branch mode, the texts sent to Claude and their length caps, and the status and partial-failure behavior of `submit_review`.
- `tests/test_server_reviews.py` (13): the routes through `TestClient`. The shapes and `notify` text for a comment, a reply and a pending comment, 422 and 409 answers, delete, each review event, an approval that is refused and leaves comments pending, Outdated after a file change, a busy lock, and the missing token.
- `tests/test_cli_reviews.py` (13): `hm task comments`, `reply` and `resolve` through `main([...])`. Hidden pending comments, the author rule for `HIVEMIND_AGENT` (unset, a valid id, `user`), refusals that exit 2, and hidden characters stripped from a reply.
- `desktop/src/test/reviewcomments.test.tsx` (20): `DiffView` without `onComment` renders no buttons, line numbering, adding a single comment and starting a review, removed lines, threads under their lines, Resolve, Outdated threads, Delete asking first, the Conversation tab order and review cards, the Finish review dialog for each event (the Approve confirm, a cancelled confirm that keeps the summary, disabled events outside review), the plan pane, the task drawer tab and the `reviews` and `events` topics.

Smaller checks sit in existing files: `tests/test_server_hub.py` (the `reviews` topic and the files the hub ignores), `tests/test_mcpserver.py` (`get_task` lists open threads only, and survives a corrupt file), `tests/test_security.py` and `tests/test_hook_policy.py` (the locked reviews folder under every path spelling, readable by agents, and `hm task comments|reply|resolve` raising no branch popup).

## Usage bar tests

The usage bar under the Claude tab (task 13, 2026-11-13) has these tests.

- `tests/test_statusline.py` (53): `hivemind-hook statusline`. `trim` against the full Claude Code payload and an API-key payload (what is kept and dropped, `NaN`, `Infinity`, booleans, negative numbers, control characters, long names), `parse` of bad input, real subprocess runs (the printed line, the usage file, garbage input, no terminal id, bad ids in the environment, no workspace), the lookup order of the user's own status line, `chain` with a fake shell (non-UTF-8 output, a failing command, blank output, a timeout that keeps the usage file, `OSError`), `shell_argv` for Git Bash and PowerShell on Windows and bash on POSIX, `settings_arg`, pruning, `read`, and that no settings file is written.
- `tests/test_statusline_server.py` (22): `manager_argv` carries `--settings` (and copies a valid `padding`), a broken settings file, `HIVEMIND_TERM_ID` set for the manager's terminal and never for shells, the `statusline` route (422 for a bad id, `null` for a missing or corrupt file, a planted key dropped, 404, 401), the hub topic and ignored files, and a run of the real hook followed by a `GET`.
- `desktop/src/test/usagebar.test.tsx` (15): every item for a full payload, missing fields left out and never shown as 0, high and limit-reached words, old data, a reset time that has passed, the empty hint, the details toggle, the request path, the bar showing only on the manager tab, the `statusline` topic refetch, and the `resetsIn`, `ageText` and `level` helpers.
- `tests/test_guardrails.py`: `hivemind.statusline` imports only the standard library and never contains the word "socket". `tests/perf/test_budgets.py`: a status line round trip stays under 400 ms and 50 in-process runs average under 5 ms. `tests/test_security.py` and `tests/test_hook_policy.py`: `.hivemind/usage/` is a locked folder, running the hook by hand is denied, and changing a `statusLine` in `.claude/` or the Claude home settings needs approval.

## Account tests

Claude accounts (task 18, 2026-11-21) have these tests. Every account test runs under `tmp_path` with `HIVEMIND_ACCOUNTS_ROOT`, `HIVEMIND_HOME` and `CLAUDE_CONFIG_DIR` pointed there, so none of them creates a folder in the real home. None of them opens a login file, and none starts Claude.

- `tests/test_accounts.py`: `accounts.py`. Loading `accounts.json` (missing, corrupt, over 64 KiB, BOM, bad entries skipped, folders that are the home, contain the Hivemind home or equal the default skipped, the 20-entry cap), `add` and `setup` (folder, links, copied `settings.json` minus `env.CLAUDE_CONFIG_DIR`, the `CLAUDE.md` import line in its home and absolute forms and its copy fallback, a deleted link coming back, a real `projects` folder kept, a link that points elsewhere kept until Repair, a deleted default target recreated), name rules and refusals, adopting an existing folder, `check`, the email read (cleaned, capped, 32 MiB skip, cached until the file changes), that the login file is never opened and `rmtree` is never called, `remove` (links only, dangling links, a link kept when it points elsewhere), `rename`, `use` (including a value that does not stick), `note_usage` and two threads adding at once.
- `tests/test_accounts_policy.py`: the hook rules for accounts. Reads, writes, copies, archives and searches of login files and whole Claude folders (Read, Grep, Glob and shell), the narrower searches and name-only commands that stay allowed, junctions to a Claude folder or an ancestor, settings of an inactive account, the claude base variable, `accounts.json` locked for writes but readable, `hm account` writes denied, the end-to-end `run_hook` denies, mod mode keeping the control denies and bypassing the login denies with a `bypassed` record, and a 64-path check staying under its time bound.
- `tests/test_cli_accounts.py`: `hm account`. `add` with and without `--no-login`, the `claude auth login` argv and environment, `login` preparing a deleted folder and for `default` inside an account shell, `list` output and problems, `use`, `rename` and `remove` texts, and exit code 2 with the error text.
- `tests/test_server_accounts.py`: the routes. `GET` shape, `env_override` and saved usage, `POST /api/accounts` and its bad bodies, the login terminal (a command terminal that leaves `session.json` alone, a missing folder created, refusals), `switch` (every live manager restarted with its session id, the account passed explicitly, a `ui.yaml` that can't be saved restarting nothing, shells untouched, remote control kept, a manager already on the target skipped, one failed restart not stopping the others, refusals), `repair`, `rename`, `remove` and the token and host checks.
- The account cases in `tests/test_connect.py` (a config folder sets `CLAUDE_CONFIG_DIR` for `claude mcp` and reads that folder's `.claude.json`), `tests/test_server_terms.py` (the child environment and `HIVEMIND_CLAUDE_BASE`, the manager's folder and status line, shells and command terminals, a missing folder refusing a manager without closing the running one), `tests/test_server_hub.py` (`accounts.json` and `ui.yaml` map to the `accounts` topic), `tests/test_security.py` (login files as hard denies, links to a drive root or an ancestor of a Claude folder, a `hm watch note` naming the home folder), and also `tests/test_mcpserver.py` (no MCP tool changes accounts), `tests/test_server_chat.py` (a transcript found through an account's `projects` link), `tests/test_statusline.py` and `tests/test_statusline_server.py` (the status line settings come from the given home).
- `desktop/src/test/accounts.test.ts`: `lib/accounts.ts`. `leastUsed` and `limitHit` (an expired window counts as 0, accounts that can't be used are skipped, ties keep list order), the state words and usage hints, `switchAccount` (no confirm when idle, the busy confirm, a busy workspace already on the target ignored, the terminal attached for the current workspace only, failed restarts toasted, a second call during a switch), and `addAccount` (login with the slug, no login without a workspace, name check).
- `desktop/src/test/accountchip.test.tsx`: the title bar chip and `LimitWatcher`. Label and tooltip, the menu rows with `aria-checked` and hints, two-click switching, the busy confirm, the mark for a manager on another account, the limit suffix, and the limit toast (one per reset time, the no-usage text, nothing without another usable account or after the reset).
- `desktop/src/test/accountsettings.test.tsx`: Settings > Claude accounts. Status words for every state, `(from CLAUDE_CONFIG_DIR)`, Use, Log in again (disabled without a workspace), rename, the remove confirm, hidden and disabled buttons for the default and active accounts, Repair, add, and the section being first.

## Usage limit continue tests

Continuing after a usage limit (task 20, 2026-11-22) has these tests. None of them starts Claude or reaches the network. The server tests use a fake session and a fake clock (`resume_api._now` and `_mono` are patched), and `HIVEMIND_HOME` is a temp folder.

- `tests/test_resume.py`: `resume.py`, all pure. `classify` against the Claude Code 2.1.330 strings (session, weekly, generic, "Usage limit reached", an Opus limit, a transient 429, a monthly spend limit, 1M-context credits, `overloaded`, missing text), `pick_reset` (named window, missing, past, the highest use for a generic limit, the later reset on a tie, nothing live), `arm` (due two minutes after the reset, the same `stop_ts` as a no-op, `unknown`, the loop guard, a new stop after `sent` re-arming), `decide` (one case for each gate in order, `moved` beating a due schedule, `switched` making it due, the 300 second cap, the 5 second quiet retry, the 30 second recheck, and the `sent` branches), `cancel`, `mark_sent`, `moved_on` (prompt and stop, older and other-agent events, bad lines, a missing file, the dropped first line of a truncated tail), `typed` (text, Enter, and the escape sequences that don't count), `load` (corrupt, wrong types, `NaN` and `Infinity`, negative numbers, long text, a bad `term`, an unknown `state`), `save` and `prompt`.
- `tests/test_server_resume.py`: the routes and the `Resumer` through `TestClient`. A `chat` broadcast arming the schedule, a due and quiet terminal getting the Esc and one paste exactly once, a relaunched terminal getting the paste without Esc, a schedule that is not due keeping a timer, each closed gate waiting with its reason and then sending (busy, approval, paused, recent output, recent input, no terminal), typed text through the input route and through the terminal socket skipping while a lone Esc does not, a manager `prompt` event skipping while a subagent event does not, the switch (off arms nothing, on arms and sends, off keeps the schedule), the strict settings body, cancel, `create_terminal` with `fresh`, another `session_id`, the same `session_id`, a plain resume and a request that finds a manager already running, an account switch making the schedule due at once, the Autopilot suffix, the delivery check (`failed` after a minute, no change after a `prompt` event or a busy Claude), two workspaces armed by one broadcast, a limit that can't be timed never sending, usage from the account map and from the manager's file, a weekly limit, the same stop handled once, a new stop after sending arming the next window, a planted schedule typing only the constant message, and the token and unknown-workspace answers.
- `tests/test_chat_hook.py`: `StopFailure` writing `limit` for `rate_limit` with the message or `error_details`, writing `null` for another error, cutting text to 300 characters, `Stop` and a normal prompt clearing it, a system notice and SessionStart leaving it alone, and a terminal without `HIVEMIND_TERM_ID` writing nothing.
- `tests/test_parity_pty.py`: `test_a_due_continue_types_escape_then_one_paste_on_a_real_pty`. The fake Claude is started in a real PTY, the test writes the chat-state `limit` and an armed schedule itself, broadcasts `chat`, and the key log shows `1b` as its own token followed by one paste whose text is the message. This is the check of the Esc, the gap and the paste on ConPTY.
- `tests/test_server_hub.py` (`resume.json` maps to the `resume` topic and is not ignored), `tests/test_hook_policy.py` and `tests/test_security.py` (`.hivemind/resume.json` is a locked file for agents under every spelling, including `echo > ` and `Set-Content`), and `tests/test_guardrails.py` (the hook still imports nothing new).
- `desktop/src/test/resume.test.tsx`: `resumeChip` for every state (the switch off, `idle`, armed with a time and with the weekday, due, `unknown` and `failed` with a bang, `sent` and `skipped` fading after 15 minutes), the chip in the usage bar (the limit text as its title, Don't continue posting to `/api/ws/demo/resume/cancel` and refetching, Dismiss, nothing for `idle`, nothing for a rejected request while the rest of the bar still shows, a `resume` change refetching), and the Settings row (On by default, a click posting `{ on: false }`, disabled until the setting has loaded, Off when the server says off). It renders `UsageBar` and `SettingsView` directly and never imports `TerminalPanel`.

Run the desktop ones with `cd desktop && npx tsc --noEmit && npx vitest run`.

## Plans view tests

The Plans view (task 14, 2026-11-16) has these tests.

- `tests/test_plans.py` (40): `plans.py`. Task plans newest first, titles (heading after a status line, headings inside a code fence skipped, no heading, control characters and the length cap), bad names, a missing folder, Claude plans matched by session slug, subagent plans (`<slug>-agent-<id>`), a slug that appears only in tool output, similar project folders (`app` and `app-2`), the same encoded folder with another `cwd`, a `cwd` in a subfolder, a missing `cwd`, the 512 KiB tail limit, no JSON parsing for a transcript without the marker, the transcript cache, the time budget and `partial`, every `plansDirectory` rule (inside the root, outside, backslash off Windows, `.hivemind/plans`, `.`, lookup order, broken JSON, non-string), a missing Claude home, the same name in two folders, the row cap, the folder entry cap, symlinks, `find` with bad names, `read_plan` (large file, bad bytes, BOM) and `display_path`.
- `tests/test_server_plans.py` (21): the routes. The list with task and Claude plans (order, fields, task link, folders), a deleted task, a plan without a heading, the detail body, a huge plan cut under 1 MiB, bad bytes, traversal and bad names, an unknown source, a 152-character name, another project's plan, a deleted file, missing folders, the open route (task plan passes the root, Claude plan does not, `OSError` gives 409, unknown name makes no call), a missing token, an unknown workspace, and each transcript read once across two list calls.
- `tests/test_server_hub.py`: `test_plan_files_map_to_tasks` (a `.hivemind/plans/` file maps to the `tasks` topic with both slash styles).
- `tests/test_guardrails.py`: `hivemind.plans` imports only the standard library, `hivemind.paths` and `hivemind.transcripts`, and never imports `socket`, `urllib` or `http`, and the word "socket" never appears in it.
- `tests/perf/test_budgets.py`: `test_plans_index_is_cached` (500 task plans, 200 transcripts of 64 KiB, 20 of them with slugs): a cold index under 1500 ms and a warm one under 150 ms. The transcripts are read once before timing so a virus scanner's first-read delay doesn't count.
- `desktop/src/test/plans.test.tsx` (12): the list (rows, source words, dates, task status), search, the source filter, selecting a row, the task link opening the drawer, Open in editor, Copy path, the empty list, a 404 detail, the truncated notes, the partial footer with Refresh, and statuses shown as words. `views.test.tsx` has the `plans` line and `queries.test.ts` checks that the `tasks` topic invalidates `plans` and `plan`.

## Source control and pull request tests

Task 15 (2026-11-17) has these tests. None of them reaches GitHub: every gh call goes to `tests/fixtures/fake_gh.py`, and every git test uses a local bare remote.

- `tests/test_gitclient_sync.py` (39): `gitclient.sync_state` and `push_branch` against real repos. Each sync kind (clean, ahead, behind, diverged, unpublished, gone upstream, no remote, detached, unborn), the push destination rules (a differently named upstream, `--track main`, `push.default` set to `matching`, `upstream`, `current` and `nothing`, a `pushRemote` that is a configured remote or a URL, a default-config `main` that is not blocked), the exact `refs/heads/<b>:refs/heads/<b>` refspec, `pull(no_rebase=True)`, the network lock, a gone upstream republished to its own remote, the unborn branch state, and branch names outside `BRANCH_NAME_RE`.
- `tests/test_server_sync.py` (38): the sync route and `POST /git/remote/{op}` and `/git/publish`. Counts in the messages, `Push rejected:`, a `force` body answered with 422 and no `--force` or `+` refspec in any recorded argv (`gitclient.git` is monkeypatched to record), a diverged pull with `pull.rebase=true`, the commits that arrived in the pull message, a diverged pull merging with `pull.rebase` set either way, and a held lock answered with 409 for every route that takes it.
- `tests/test_ghclient.py` (52): `split_diff` (per-file clip, 300 files, 60,000 lines, a path with spaces), `explain`, label and reviewer validation, and `gh()` stdin (byte-exact multi-line non-ASCII text with no `\r\n`, no input when there is no stdin).
- `tests/test_server_pulls.py` (60): the gh routes. Exact argv for create, edit, comment, review and merge with the body on stdin, push before create (the bare remote's ref at `pr_create` time equals the local sha), head equal to base refused before any push, an unresolved base with gh failing, the merge guard (unpushed commits, dirty tracked files, a local branch at the PR head, a branch name `can't be checked`), `--match-head-commit`, checks, repo metadata, the big diff and the diff error, fork PRs, and rate-limit and network errors explained.
- `tests/fixtures/fake_gh.py`: new modes `fork`, `no-checks`, `not-found`, `diff-error`, `big-diff`, `rate-limit`, `network` and `no-remote`, alongside the existing `signed-out`, and the variables `FAKE_GH_HEAD_REF` and `FAKE_GH_HEAD_SHA`. With `FAKE_GH_LOG` set, a body read from stdin is logged as a second line `["<stdin>", text]`, so `c[:2]` checks on the argument lines keep working.
- `tests/conftest.py`: fixtures for a bare remote and a second clone, with `GIT_CONFIG_GLOBAL` pointing at an empty file and `GIT_CONFIG_NOSYSTEM=1`, `git init --bare -b main` and `git clone -b main`. Git for Windows' system config sets `init.defaultbranch=master` and `pull.rebase=false`, which would otherwise change what these tests check.
- `desktop/src/test/gitsync.test.tsx` (64): the state words and symbols, `primarySync`, the commit toast texts and its Push action, `pushNow` with the "Pull first?" confirm, the busy store, the status bar item, palette commands, ChipsInput and MarkdownEditor.
- `desktop/src/test/scm.test.tsx` (35): Source control. The sync banner and Show commits, one primary button per state, Push disabled when diverged, Commit and push, Create branch here, Add a remote, a blocked push with no Push button, and View pull request or Create pull request.
- `desktop/src/test/pulls.test.tsx` (49): the PR detail toolbar, the Review, Edit and Merge dialogs (methods the repo allows, warnings, a 409 keeping the dialog open), the Checks tab symbols (a hyphen for a skipped check), the Files tab with files not sent, inline errors with Try again, and the New PR dialog (existing PR, push first, head equal to base, success opening the GitHub view).

Run the desktop ones with `cd desktop && npx tsc --noEmit && npx vitest run`.

## Chat parity tests

The chat has to do what the Claude terminal does. `tests/fixtures/parity.json` lists the 85 rows P01 to P85 of the parity matrix (PLAN.md "Chat parity (task 19)") as `{ "id", "title", "layers", "state" }`. `state` is `planned`, `covered` or `na`. `layers` names where the row is tested: `py` is `tests/test_parity_server.py`, `pty` is `tests/test_parity_pty.py`, `ui` is `desktop/src/test/parity.test.tsx` (or any other `desktop/src/test/*.test.tsx`).

- A test for a row starts with the row id: `def test_P07_...` in Python, `it("P07 ...")` in vitest. `tests/test_parity_meta.py` fails when a `covered` row has no such test in a layer it lists, when a test names an id that is not in the ledger, and when the ids are not exactly P01 to P85. To cover a row, write its tests and change its `state` to `covered` in the same change. `planned` rows need no test until the final unit.
- `tests/fixtures/fake_claude.py` is a stand-in for `claude`. It uses only the standard library, never starts the real program and is started through `launch.claude_args` in a real PTY. It reads raw input (a bracketed paste, text ended by Enter, or one key or escape sequence per token) and logs each token as hex to `FAKE_CLAUDE_LOG`. `FAKE_CLAUDE_STATE` is the chat state directory (`<workspace>/.hivemind/chat`), `FAKE_CLAUDE_PROJECTS` is the folder for its transcripts and `FAKE_CLAUDE_SCRIPT` is a scenario file from `tests/fixtures/fake_claude/`. A scenario is a list of rules `{"match": "paste" | "paste:<text>" | "text:<exact>" | "key:<hex>", "do": [...]}` with the actions `screen`, `lines`, `state`, `session`, `sleep` (at most 0.2 seconds) and `exit`. Without a script a paste appends a user line and an assistant line "got <text>".
- The conftest fixture `parity_claude` is a factory: `fake = parity_claude("commands", root=ws)` patches `launch.claude_args`, sets the env vars and returns a `FakeClaude` with `log_bytes()`, `transcript()`, `state()`, `wait_log(count)` and `wait_for(condition)`. To add a scenario, add a JSON file next to `commands.json`; to add a transcript shape, add a `.jsonl` file under `tests/fixtures/transcripts/` (`{text}` is replaced by the last text sent; `parentUuid` may be `@-N` for the line N back).
- Screen fixtures are plain text files in `desktop/src/test/fixtures/screens/` (the one copy; the fake reads them by path, vitest loads them through `desktop/src/test/screenFixtures.ts`). Fixtures named `alt-*` are shown on the alternate buffer.

## Looking at the UI by hand

- `uv run hm mock` in a test workspace writes fake activity so every pane has data.
- `uv run textual console` in one terminal and `uv run textual run --dev hivemind.tui.app:HivemindApp` in another shows log output and layout errors live.
- Try 80x24, 120x36 and a full-screen window; the themes (palette "Theme:"); `--plain`; `NO_COLOR=1`; `HIVEMIND_REDUCED_MOTION=1`.
- Hook problems land in `.hivemind/hook-errors.log` of the workspace (or `~/.hivemind/hook-errors.log` when no workspace was found).
