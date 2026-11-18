# BeeAvatar

A bee is drawn as a hexagon with its initials, and while it works the hexagon sits inside a progress ring.

## Hex sizes (`.hv-hex`)
| Class | Size | Initials | Where |
| --- | --- | --- | --- |
| `.is-xs` | 16 × 18 | 7.5px | Task cards, the Hive drawer |
| `.is-sm` | 22 × 25 | 9.5px | Inside a progress ring |
| default | 28 × 32 | 10.5px | A bee's chat message |
| `.is-md` | 32 × 32 | 11px | Settings role rows, team lists |

The hexagon is `clip-path: polygon(50% 0, 100% 25%, 100% 75%, 50% 100%, 0 75%, 0 25%)`, pointy top.

## Ring (`.hv-ring`)
40px conic ring: `--ring` up to `--pct`, then `track-ring`. Inner disc 33px in `bg-raised`. Classes: default honey, `.is-done` ok, `.is-idle` idle, `.is-fail` fail. The color changes over `dur-ring`.

## Fills by status
Working: `honey-tint-strong` with `honey` initials. Needs you: solid `honey` with `on-honey`. Done: `ok-soft` with `ok`. Idle: `hex-idle` with `ink-muted`.

## Rules
- Initials are two capitals from the role (FE Front-end, BE Back-end, TE Test Engineer, DC Docs, RV Reviewer, MG Manager, IN Intern, PL Planner, BD Builders).
- The Manager uses the logo tile, not a hex.
- Pull requests reuse the ring with the number inside in mono.
