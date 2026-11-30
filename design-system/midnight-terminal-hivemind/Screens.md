# Screens

Hivemind has seventeen screens plus a shared sidebar and the search command bar. Every screen uses the app shell from the README (sidebar + main column) and the page anatomy (serif title, muted subtitle, actions right). Sample data throughout is the "auth v2" rollout in the `hivemind` repo.

## The sidebar (shared on every screen)

Top to bottom, 22px vertical padding, 14px sides, 16px gaps:

1. **Wordmark row** — "hivemind" in Instrument Serif 24px, and a 32px round notifications button (`bg-150`, bell icon) with a 7px yellow unread dot.
2. **Logo search button** — 48px tall, `radius-lg`-ish 16px, `bg-150` with an `accent-line`-at-22% inset edge. Left: the 34px yellow hexagon logo with a black magnifier. Middle: "Search anything". Right: "⌘K" in `ink-faint`. Opens the command bar.
3. **Groups**, each with an 11.5px `ink-faint` label and 36px items (16px icon, 11px gap, `nav` text):
   - **Work** — Home · Inbox (yellow count badge) · Review (neutral count badge) · Agents · Plans · Tasks
   - **Code** — Workspace · Run & preview · GitHub · History
   - **Integrations** — Gelato Connect (yellow live dot)
   - **Setup** — Context · Usage · Environment · Settings
4. **Account card** at the bottom — 32px yellow avatar "N", name, and `repo · branch` in mono.

Active item: `bg-250`, `ink`, weight 500, `nav-marker`. Inactive: `#b4b6ba` text. Implemented once as a component that takes `active`.

## 1 · Home — terminal

The terminal panel takes the left ~70%: session tabs (one per agent, pill style with a status dot), the model name, a Pause button, the Ghostty/Claude Code output, the prompt box and the status line (`? for shortcuts` · `⏵⏵ accept edits on` · `NN% context left`). The right column (max 400px): the approval card when something is waiting, an Agents card (avatar, name, task, status; clicking switches the terminal session), and two link tiles — Plan % and Pull requests.

## 2 · Agents

Title + "5 in this workspace · $X spent today", a filter segmented control (All / Working / Waiting / Done, with counts). A responsive grid of agent cards: avatar, name, role · model, status pill, task, three mini stats (tokens, cost, context %), a context bar, the branch in mono, Pause/Resume and Open (or yellow Review for waiting agents). The last tile is the outlined **New agent** card: task input, model segmented control, "Spawn in new worktree".

## 3 · Plans

Left: plan cards (title, status pill Active/Draft/Shipped, "n of m steps · when", progress bar). Right: the plan document — file path in mono, serif title, "Led by … · branch · started …", a big serif percentage, then phases (Discovery / Build / Ship) of plan steps with round checkboxes, owner on the right and note pills (yellow when waiting on you). Footer: "Discuss with Manager" (inverted) and "Linked pull requests" (ghost).

## 4 · GitHub

Left: PR cards (number, title, author · checks, state pill; "Ready" is solid yellow). Right: PR detail — `#n · branch → main`, serif title, `+adds / −dels across n files`, Ask reviewer (ghost) and Merge (yellow only when mergeable), a Checks / Files / Commits segmented control and the matching list.

## 5 · Settings

Left: a serif "Settings" title and section links (Permissions, Models, Integrations, Usage limits). Right: a switches card (auto-accept edits, ask before staging, block production, let Manager merge green PRs), a Default models card (a segmented control per role), and two cards side by side: Integrations (GitHub, Linear, Postgres, Slack) and Daily limit (serif amount, bar, input).

## 6 · Inbox

Title + "n waiting on you", filter (Waiting / All / Handled). A list of attention cards — permission (yellow edge), question, plan sign-off, ready to merge, FYI — each with avatar, "agent verb", kind · time, an optional mono command well, body text, actions and a link to the source. Handled items dim to 60%. Keyboard hint line at the bottom.

## 7 · Review

Header with "Compare agents" (ghost) and "Accept all in file" (yellow). Left: changed files grouped by agent with +/− counts. Right: the diff card — path and reason, hunks with a `bg-150` header (Reject / Accept, or the decision + Undo), mono lines (added `accent-pale` on a 7% yellow tint, removed struck through in `ink-faint`), and a comment box "Send to agent".

## 8 · Workspace

A yellow conflict banner when two agents edit the same file. Left: the file tree card (indent 18px per level, agent initials chips, change counts; the conflicting file row is tinted yellow). Right: worktree cards (branch, agent pill, path · sync state). Filter: All files / Touched by agents.

## 9 · Run & preview

A grid of process cards (Dev server, Test watcher, Redis, Storybook) with a status dot and Start/Stop. Below: the preview card — reload button, URL pill, Desktop/Tablet/Phone sizes, the app rendered on a striped ground — and a right column with the Tests card (serif counts, failing in `danger-ink`, "Ask api-worker to fix") and dev-server logs in mono (warnings yellow, errors `danger-ink`).

## 10 · History

A search field ("what did api-worker change yesterday"). Left: sessions grouped by day. Right: the session — agent · time range · cost, serif title, the "why", then a vertical timeline (yellow dots are checkpoints with "Rewind to here"), and Resume session / See full diff.

## 11 · Tasks

Source filter (All / Linear / GitHub Issues) and one card listing tasks: priority square (urgent is yellow), id in mono, title and labels, then either "Make a plan" + yellow "Hand to agent", or a yellow status pill once assigned.

## 12 · Context

Left: a CLAUDE.md editor card with file tabs (project, folder, personal), token count, Save; mono lines with headings in yellow. Right: context-used bars per agent, then Skills, MCP servers and Hooks cards made of rows with switches.

## 13 · Usage

Range control (7 / 14 days), four stat tiles, a bar chart of spend per day against the dashed daily-limit line (today's bar yellow, others `#3a3b3f`), a By agent table with bars, and a By model stacked bar.

## 14 · Environment

Environment tabs (Development / Staging / Production), "Add variable", and a table: name (mono), masked value, used by, and an "Agents can use" switch. Production shows a yellow lock banner and disables the switches.

## 15 · Notifications

Left: recent notifications (yellow unread dot, bold title when unread). Right: "Tell me when…" — a grid of checkboxes for Desktop / Phone / Email per event, and quiet hours.

## 16 · Search (command bar)

Opened from the logo button or ⌘K. The app stays visible, dimmed from the bottom by a gradient. Bottom-centre, 780px wide: a results card (up to six rows: numbered key chip, type, label, hint), scope chips (All · @ Agents · Files · # PRs · Gelato orders · > Actions), the 62px yellow input pill with a black hexagon logo, and a hint line (1–6 open, tab switch scope, ⌘⏎ ask Manager).

## 17 · Gelato Connect

Header: serif title + yellow "Connected" pill, subtitle "Gelato Connect Workflow · Order Intake API · G&L Printing", "Run live test" (ghost) and "Onboard a customer" (yellow). Customer cards (Givenly, Whitestone): orders today, failed (danger when > 0), postbacks, a note about keys and postbacks; plus an outlined "Add a customer" card. Below: the Order intake list (All / Failed / Shipped; rows with time, customer, order id, detail and a code pill — 422 danger, Shipped yellow, 200 neutral) and a right column with the selected order (a failure shows the productName diff and missing variant, "Hand to an agent" and "Fix mapping & retry") and a Connection card (API health, scoped keys, postbacks, webhook endpoint).
