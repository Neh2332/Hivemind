# Apply with Claude Code

Use this when restyling an existing Hivemind codebase. Download this design system (README, tokens.json and the other sections) into the repo at `design-system/midnight-terminal-hivemind/`, open Claude Code in the repo, and paste the prompt below. It audits first, plans, waits for your go-ahead, then applies the system and swaps the terminal for Ghostty in small, reviewable steps.

```text
You're working in my Hivemind repo (a desktop coding harness that runs a team of Claude Code agents).
Goal: restyle Hivemind to the "Midnight Terminal Hivemind" design system and make the main terminal Ghostty.

The design system is in ./design-system/midnight-terminal-hivemind/ :
README.md (read first — principles, colour, type, layout, status mapping), tokens.json (exact values),
Screens.md (all 17 screens + sidebar + command bar), Ghostty.md (terminal look, Ghostty theme, embedding options),
Implementation.md (CSS variables, app shell, rules), components/*/README.md + preview.html (markup for each component).
Treat tokens.json as the source of truth for every value. Don't invent colours, fonts or spacing.

STEP 1 — AUDIT (read only, no edits).
Explore the codebase and write docs/hivemind-audit.md covering:
- framework, build tool, styling approach (CSS, CSS modules, Tailwind, CSS-in-JS) and where colours/fonts/spacing are defined today
- the app shell / layout and the list of screens and routes
- the current terminal: library, renderer, how PTYs are spawned, how `claude` is launched, one session or many
- how Hivemind talks to Claude Code today (MCP server, hooks, Claude Agent SDK, plain CLI)
- a gap table: every screen in Screens.md (plus sidebar, logo search button, command bar) → exists / partial / missing, with file paths
- every hard-coded colour, font and radius you find that will need replacing (count + locations)

STEP 2 — PLAN. Enter plan mode and propose the change list for steps 3–7, with the terminal option you recommend
and why. STOP and wait for my approval before editing anything.

STEP 3 — TOKENS AND BASE.
On a new branch `design/midnight-terminal-hivemind`: add every token from tokens.json as a CSS custom property with the
same name (or extend the Tailwind theme with those exact names/values if the app uses Tailwind), load Instrument Serif,
Inter and JetBrains Mono, add the base styles from Implementation.md, then replace hard-coded values with tokens.

STEP 4 — SHELL AND SHARED COMPONENTS.
Rebuild the sidebar exactly as Screens.md describes (groups Work / Code / Integrations / Setup, 16px stroke icons, the
yellow hexagon logo search button, account card). Add the bottom command bar on ⌘K and on the logo button: search
anything (agents, files, PRs, plans, Gelato orders, actions), scope chips, numbered results 1–6. Build the components in
components/ (Button, Status pill, Segmented control, Card, Stat tile, Switch, Agent row, Plan step, Approval card,
Diff hunk, Terminal panel) as reusable components in our framework.

STEP 5 — SCREENS.
Restyle every existing screen to match Screens.md using only those components and tokens. For screens that don't exist
yet, create them with the documented layout wired to real data where we have it; where we don't, leave a clear TODO and
list it in your report. Never ship fake data.

STEP 6 — GHOSTTY TERMINAL.
Replace the main terminal with Ghostty:
- First check the current state of libghostty / libghostty-vt and its bindings for our stack (libghostty-vt 1.0 shipped
  Nov 2026; web terminals like Restty build on it). Choose: embed via libghostty (native) or a libghostty-vt web terminal
  (Electron/Tauri/web), with xterm.js + WebGL as the fallback. Explain the choice.
- One PTY per agent session; the session tabs switch which PTY is shown; resize with the panel; scrollback; mouse
  selection; clickable URLs and file paths; Shift+Enter inserts a newline in Claude Code.
- Apply the "Midnight Terminal Hivemind" Ghostty theme and settings from Ghostty.md (JetBrains Mono 12.5–13px, ~1.75
  line height, padding 24×20, bar cursor in #facc15).
- Keep the old terminal behind a feature flag until the new one is verified.
- Also give me the standalone Ghostty theme + config for ~/.config/ghostty — show me the diff and ask before writing to
  my home directory.
- Tell me to run /theme in Claude Code and pick the dark ANSI-colours-only theme.

STEP 7 — VERIFY AND REPORT.
Run the app, typecheck, lint and tests. Take a screenshot of every screen and the command bar. Check text contrast
(≥4.5:1; only ink-faint hints are exempt). Report: what changed, screenshots, anything still missing, and any place
you had to deviate from the design system and why.

Constraints: small commits per step; don't change business logic, APIs or data models; don't touch .env, secrets or
production config; ask before adding dependencies other than the terminal library and fonts.
```
