# MiniComposer

The "Ask the hive" bar at the bottom of every section, which sends to the Manager without leaving the section.

## Anatomy
`.hv-glass.hv-mini`: max 760px (`mini-composer`), `radius-16`, padding 7 / 7 / 7 / 14. The logo at 19 × 18, a one-line input at 14.5px, and a 36px send button with `radius-11`.

## Rules
- Each section has its own placeholder that names what the hive can do there, for example "Ask the hive to fix a check, open a pull request or triage issues…".
- Sending clears the input and shows a Toast: "Sent to the Manager in Hive chat."
- It floats over the same fade as the main composer. Scroll content keeps 130px bottom padding (`space-130`) so nothing hides under it.
