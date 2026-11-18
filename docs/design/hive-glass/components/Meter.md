# Meter

Small measures: the effort bars, the context ring and progress bars.

## Parts
- Effort (`.hv-effort`): four 3px bars, 5 / 8 / 11 / 13 px tall, 2px apart, `radius-1`. Lit bars are `honey`, the rest `track`. Low lights 1, Medium 2, High 3, Max 4.
- Context ring (`.hv-ctx`): 22px conic ring in `ink-soft` to `--pct` over `track`, inner hole 16px `bg-input`. Its title says "Context used".
- Bar (`.hv-bar`): 6px tall, 3px radius, `track-ring` ground. Fill `honey` for in progress, `.is-ok` for done, `.is-fail` for failing. Width changes over `dur-bar`.

## Daily limit colors
Under 60% `ok`, 60 to 89% `honey`, 90% and up `fail`.

## Rules
- A meter always sits next to a number or word ("1.2M of 2.0M tokens today", "High").
