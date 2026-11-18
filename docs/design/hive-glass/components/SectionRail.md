# SectionRail

The 64px glass column on the far left that moves between Hive chat and the sections.

## Anatomy
- `.hv-glass.hv-rail`: 64px wide, `radius-18`, padding 14 / 0 / 12, items 6px apart, centered.
- Logo slot (`.hv-rail-logo`): 42px square, 10px below it; the logo at 28 × 26 with a honey drop-shadow glow. It always goes to Hive chat.
- Links (`.hv-rl`): 42px squares, `radius-13`, 20px icons. Order: Hive chat, Workspaces, Tasks, Dev tools, GitHub, then a flexible spacer, then Settings.
- Tooltip (`.hv-tip`): 14px to the right, fades and slides 4px in over `dur-fast`.
- Badge (`.hv-badge`): top-right, 15px tall, `honey` fill, `on-honey` text, `badge` type.

## States
- Idle: `ink-muted` icon. Hover: `fill-hover` and `ink`.
- Active (`aria-current="page"`): `honey-tint` fill, `honey` icon and a 3 × 18 px honey bar 11px left of the link with `shadow-rail-active`.

## Consumer provides
The current section, and the counts for badges (tasks waiting for approval, failing checks or open approvals on GitHub).

## Rules
- Exactly one link has `aria-current="page"`. In a chat it is Hive chat.
- Badges show counts of things waiting on the user only. Never a badge for "new".
- Every link has an `aria-label`; the tooltip repeats it for sighted users.
- The rail hides below 640px (`hide-rail-below`).
