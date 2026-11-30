# CommandBar
The bottom-docked search for anything in Hivemind, opened by the logo button or ⌘K.

The app stays visible; a gradient from `rgba(6,7,8,.96)` at the bottom to transparent dims it. Bottom-centre, 780px wide (max 100% − 48px), 40px from the bottom, gap 10px:
1. **Results card** — `rgba(20,21,24,.95)` with 20px blur, inset edge, `radius-lg`+ (20px), padding 8px. Up to six rows, 46px, radius 14px: a 24px key chip (1–6, mono, `radius-xs`), the type (Agent, File, PR, Order, Plan, Action) in 11.5px (`accent` for Gelato orders), the label, a hint on the right. The first row is highlighted `bg-350` with a yellow key chip.
2. **Scope chips** — All · @ Agents · Files · # PRs · Gelato orders · > Actions; selected chip inverted (`invert` / `bg-000`).
3. **Input pill** — 62px, `accent` fill, `accent-ink` text 16px 500, the inverted logo on the left, an esc pill on the right, `accent-glow` beneath.
4. Hint line — "1–6 open a result · tab switch scope · ⌘⏎ ask Manager" in `ink-faint`.

Typing filters across every type. No match: "No matches. Press ⏎ to ask Manager instead."
