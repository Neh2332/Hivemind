# Icons

Hivemind's icons are simple line drawings on a 24 × 24 grid that take the text color.

## Spec
- `viewBox="0 0 24 24"`, `fill="none"`, `stroke="currentColor"`, round caps and joins.
- Stroke width: 1.7 in the rail (20 px), 1.8 for 13 to 16 px tool icons, 2 for 11 to 14 px marks, 2.2 for the send arrow, 2.4 for the small close ×.
- Sizes: 20 px in the rail, 16 px in toolbars and panel heads, 13 px inside buttons, 11 px inside removable chips.
- Always `aria-hidden="true"`; the button or link carries the label.

## Set
chat, workspaces, tasks, dev-tools, github, settings, hive, send, options, new, chevron-down, switcher, close, pause, stop, message, check, lock. The repo copy holds each as an SVG file.

## Rules
- Color comes from the parent: `ink-muted` idle, `ink` on hover, `honey` when active or when the icon marks the hive.
- Status uses text symbols, not icons: ● working, ◆ needs you, ○ queued, ‖ paused, ✓ done, ■ stopped, ✗ failing.
- No emoji anywhere in the interface. No filled or duotone icons. No icon fonts.
- The logo is the only raster image in the interface.
