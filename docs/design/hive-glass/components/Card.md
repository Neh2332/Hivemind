# Card

A glass card for one thing in a list or board: a task, a pull request, a workspace.

## Anatomy
`.hv-glass.hv-card`: `radius-16`, 14 × 16 px, `.hv-lift` on hover. Common layouts:
- Row card (pull requests, issues): a 40px ring or mono number on the left, title (`row-title`) and a mono sub-line in the middle, status and a `ink-faint` meta line on the right.
- Board card (tasks): mono "#18 · workspace" and the status on top, the title, a progress bar, then the bees as small hexes and a one-line note.
- Workspace card: hex initials tile, name, branch chip, bee and task chips, a strip of 24 activity bars, then "Switch to it" and "Open chat".

## States
Selected: border `honey-select`. The selected card's details show in the Drawer.

## Rules
- Clicking a card selects it and fills the drawer; it never navigates away.
- Numbers, branches and paths use mono. Titles use sans.
