# SegmentedControl
Pill track of options used for every filter and tab in Hivemind.

Track: `bg-100` (or `bg-000` inside a card), padding 4px, gap 4px, `radius-pill`. Options: 34px tall (28–32 when compact), padding 0 14px, 13px. ON: `bg-250`, `ink`, weight 500. OFF: `ink-soft`. Counts after the label in `ink-muted`.

Markup: `role="tablist"` on the track, `role="tab"` + `aria-selected` on options. The yellow variant (ON = `accent` fill, `accent-ink` text) is used only for a mode switch inside an overlay (Ask Manager / Search).
