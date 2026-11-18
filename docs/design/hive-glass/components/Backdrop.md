# Backdrop

The fixed ground behind every Hivemind screen: `bg`, a faint honeycomb, two drifting honey orbs and a vignette.

## Anatomy
- `.hv-backdrop`: absolute, fills the window, `pointer-events: none`, sits under everything.
- `.hv-comb`: the honeycomb. A 55.4 × 96 px hexagon tile drawn as a mask and filled with `comb`.
- `.hv-orb-top`: 560 px disc, left 26%, top −220 px, `honey-glow` fading to nothing at 65%, blurred `blur-orb-top`, drifting `translate(140px, 90px) scale(1.15)` over `dur-orb-top`.
- `.hv-orb-bottom`: 640 px disc, right −160 px, bottom −220 px, `amber-glow`, blurred `blur-orb-bottom`, drifting `translate(-160px, -70px) scale(0.9)` over `dur-orb-bottom`.
- `.hv-vignette`: `radial-gradient(ellipse at 50% 40%, transparent 35%, shade)`.

## Rules
- Render it once, at the window root. Glass panels need it behind them: without it, glass reads as flat grey.
- Order matters: comb, top orb, bottom orb, vignette.
- Both orbs stop under `prefers-reduced-motion` and under the Reduce motion setting (`data-motion="reduce"` on the root).
- High contrast sets `comb`, `honey-glow`, `amber-glow` and `shade` to transparent, so the ground is plain black.
- Never put content inside the backdrop, and never add a third orb.
