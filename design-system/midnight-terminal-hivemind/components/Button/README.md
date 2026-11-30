# Button
Pill-shaped action button in four looks: primary (yellow), ghost, inverted and disabled.

## Use
- **Primary** (`accent` fill, `accent-ink` text): the one main action in a region — Approve, Merge, New agent, Hand to agent. One per region.
- **Ghost** (`fill-ghost`): every secondary action — Pause, Deny, Not now, Ask reviewer.
- **Inverted** (`invert` fill, `bg-000` text): a strong neutral next step — Open, Discuss with Manager, Send to agent.
- **Disabled**: `bg-200` fill, `ink-faint` text, `cursor: default` (e.g. Merge when checks fail).

## Sizes
`control-lg` 40px (page headers, padding 0 20px), `control-md` 34px (in cards, 0 14px, 13px text), `control-sm` 30px (hunk headers, 12.5px).

## Rules
Radius `radius-pill`. Label weight 500, sentence case, a verb. Real `<button>` (or `<a href>` when it navigates). Shortcut, when there is one, goes after the label: "Open plan ⏎".
