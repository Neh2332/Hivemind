# Button

Hivemind has one honey button style for the main action and one outlined style for everything else.

## Variants
| Class | Use | Size |
| --- | --- | --- |
| `.hv-cta` | The one main action in a view: Approve, Merge, Push, Yes | 34px, padding 0 15px, `radius-10`, `cta` type |
| `.hv-btn` | Secondary actions: Send back, Re-run, Fetch, Remove | 32px, padding 0 12px, `radius-10`, 13px |
| `.hv-btn-sm` | Answers inside an approval box | 32px, padding 0 14px, `radius-9`, 13.5px |
| `.hv-ghost.hv-tool` | Toolbar buttons with no border: Options, model, effort, New chat | 32px, padding 0 10px |
| `.hv-send` | Send in the composers | 36px square, `radius-12` (`radius-11` in the mini composer) |

## States
- CTA hover: `honey-hover` and `shadow-honey-hover`; press: scale 0.97. Disabled: `honey-pending`, no glow.
- Secondary hover: `fill-hover`, text `ink`. Disabled: 45% opacity.
- Focus: 2px `honey` outline, 2px offset, on every button.

## Rules
- At most one honey button per view or dialog.
- Labels are verbs that name the result: "Approve and mark done", "Merge into main", "Ask a bee to fix". Never "OK" or "Submit".
- Icons in buttons sit left of the label at 13px.
