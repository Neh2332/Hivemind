# HivePanel

The glass panel inside the chat that shows the bees working on that chat, one row per bee, titled by its job.

## Anatomy
- Panel (`.hv-glass.hv-hive`): `radius-18`, 6px padding.
- Head (`.hv-hive-head`): honey hex icon, "Hive" in 600 `ink-soft`, then a `ink-muted` summary ("3 bees on Preview reload button").
- Row (`.hv-bee`): `radius-13`. Its header button (`.hv-bee-head`) holds:
  - the progress ring (`.hv-ring`, 40px, `--pct`) around a 22 × 25 hex with the bee's initials,
  - the job title (`row-title`, one line, ellipsis), the role · model · effort line (`caption`, `ink-muted`) and the current action (13px),
  - on the right the status (symbol and word) and a mono timer (`.hv-time`),
  - a chevron that rotates 180° when open.
- Expanded (`.hv-bee-more`, indented 64px): the step list (`.hv-steps`), then Pause, Stop, Message this bee, and a quiet model segment for this bee only.

## Status mapping
| Status | Ring | Hex | Status text | Action line |
| --- | --- | --- | --- | --- |
| Working | `honey` | `honey-tint-strong` / `honey` | ● Working, `ink` | shimmer |
| Needs you | `honey` | `honey` / `on-honey` | ◆ Needs you, `honey` | `honey`, plus the approval box |
| Queued, paused, stopped | `idle` | `hex-idle` / `ink-muted` | ○ ‖ ■, `ink-muted` | `ink-muted` |
| Done | `ok` | `ok-soft` / `ok` | ✓ Done, `ok` | `ink-muted` |

A row that needs you gets `honey-faint` fill and a `honey-line` border; an open row gets `fill-row-hover` and `line`.

## Consumer provides
Per bee: initials, job title, role, model, effort, status, progress (0 to 100), current action, elapsed seconds, steps, and an approval question when one waits.

## Rules
- Sort rows: Needs you, Working, Paused, Queued, Done, Stopped.
- Title each bee by its job ("Front-end: reload button"), never by agent id.
- Never show code or diffs here. The action line is a plain sentence.
- One panel per chat turn that started bees; later updates change the rows in place.
