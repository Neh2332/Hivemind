# TerminalPanel
The Ghostty terminal running Claude Code, framed as Hivemind's main card.

Card `bg-100`, `radius-xl`, `edge`. Header: session tabs (pills, 32px, `bg-250` when on, `ink-muted` off, 6px status dot — `accent` for active agents, `ink-ghost` otherwise), model name, ghost Pause. Body: Ghostty with the Midnight theme — JetBrains Mono 12.5px / 1.75, padding 24px 28px, output anchored to the bottom. Claude Code marks: `●` tool (yellow; `danger` on failure), `⎿` result (`ink-muted`, elbow `ink-ghost`), `>` user prompt (`ink-muted`), `✻ Working…` (`accent`, pulse). Prompt box and status line are drawn by Claude Code. One PTY per session; tabs switch which PTY shows. See the Ghostty terminal section for the theme and embedding.
