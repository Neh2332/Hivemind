# Glass

Glass is the only surface material in Hivemind: a translucent warm-dark fill, a backdrop blur, a 1px hairline and a top highlight.

## Recipe
`.hv-glass` = background `glass` · `backdrop-filter: blur(blur-glass) saturate(150%)` · 1px border `line` · `shadow-glass`.

| Use | Radius | Padding |
| --- | --- | --- |
| Rail, sidebars, drawers, hive panels, settings sections | `radius-18` | 16px (`space-16`) |
| Cards in a list, menus, the mini composer | `radius-16` | 14 × 16 px |
| Main composer | `radius-20` | 12 / 12 / 10 / 16 px |
| Toasts | `radius-14` | 12 × 14 px |
| Tooltip | `radius-8`, fill `glass-solid`, no shadow | 5 × 10 px |

## States
- Selected card: border `honey-select`.
- Hover on a card: `.hv-lift` raises it 2px over `dur-lift` with `ease-out`.
- Focused composer: border `honey-focus`, shadow `shadow-composer-focus`.

## Rules
- Glass always floats over the Backdrop with a 12px gutter (`space-12`) from the window edge and from its neighbors.
- Never stack glass on glass more than one level deep. Rows inside a panel use fills (`fill-row-hover`, `honey-faint`), not more glass. The exception is a suggestion pill or button that drops its shadow (`box-shadow: none`).
- Never use a solid opaque panel in night or dusk. High contrast makes glass nearly opaque on purpose.
- The blur strength is a user setting (0 to 40 px). Read it from `blur-glass`, never hard-code 22px.
