# Menu

A glass popover with a short hint and a list of choices, used for model, effort and options.

## Anatomy
- `.hv-glass.hv-menu`: `radius-16`, 6px padding, 300 to 320 px wide, enters with `.hv-pop`.
- Hint (`.hv-menu-head`): 12px `ink-muted`, says what the choice applies to ("Model for the Manager and new bees").
- Items (`.hv-menu-item`): `radius-10`, 8 × 10 px, a text block (`.hv-menu-text`) with a 500 13.5px name and a 12px `ink-muted` description, a honey ✓ on the chosen one. Effort items lead with the four-bar meter.
- Separator (`.hv-menu-sep`): 1px `line-soft`.

## Rules
- Use `role="menu"` and `menuitemradio` with `aria-checked`; Esc and an outside click close it.
- Model choices: Opus, Sonnet, Haiku. Effort: Low, Medium, High, Max. Options are switches inside the same menu shape, plus "Bees at once 1 to 6".
- Every item gets a one-line description in plain words.
