# SegmentedControl

A row of mutually exclusive choices in a track: the composer's mode switch, and the quieter model and effort pickers.

## Variants
- Mode (`.hv-seg`): track `fill-subtle`, `line` border, `radius-11`, 2px padding; buttons 28px, padding 0 12px, `radius-9`, 13px 500. Selected: solid `honey`, `on-honey` text.
- Quiet (`.hv-seg.is-quiet`): track `radius-10`, 3px padding; buttons 26px, `radius-7`, 12.5px. Selected: `honey-tint-strong` with `honey` text. Used per role in Settings and per bee in the hive panel.

## Rules
- Buttons use `aria-pressed`; the track has `role="group"` and an `aria-label`.
- Only the composer's mode switch gets the solid honey selection. Everything else uses the quiet style so the one solid pill stays special.
- Background and color change over 160 to 180 ms.
