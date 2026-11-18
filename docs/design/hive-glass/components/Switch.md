# Switch

An on/off row with a label, a one-line description and a small honey switch on the right.

## Anatomy
- `.hv-switch` button with `role="switch"` and `aria-checked`. The whole row is the hit area; it bleeds 8px into the panel padding so its hover fill lines up.
- Text (`.hv-switch-text`): label at 13.5px 500, description at 12px `ink-muted`.
- Track (`.hv-track`): 34 × 20, `track` when off, `honey` when on. Knob: 16px, `ink-soft` off, `on-honey` on, slides from 2px to 16px over `dur-base` with `ease-out`.

## Range
Sliders (`.hv-range`) use the native input with `accent-color: honey`, a label row above with the current value in mono.

## Rules
- Use a switch for settings that apply at once. Use a button for actions.
- Every switch has a description that says what changes, in plain words.
- Locked items (things that always ask) show a lock icon and the word "Locked" instead of a switch.
