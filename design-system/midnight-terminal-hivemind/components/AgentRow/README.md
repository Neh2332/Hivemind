# AgentRow
One agent in a list: avatar, name, task and status.

Row: `radius-md` (14px), padding 11–12px, gap 14px; selected row `bg-200`. Avatar 36–38px circle with two-letter initials (12px, 600): active agents (working or waiting) `accent` fill / `accent-ink`; others `bg-300` / `ink-muted`. Name 500; task as caption in `ink-muted`; status word on the right in caption — `accent` + 600 when waiting, else `ink-muted`. Clicking a row switches the terminal to that agent's session.
