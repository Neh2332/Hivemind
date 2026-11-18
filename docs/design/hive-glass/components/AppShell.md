# AppShell

The whole Hivemind window: Backdrop, then rail, sidebar, main column and an optional drawer, each glass with a 12px gutter.

## Layout
| Column | Width | Notes |
| --- | --- | --- |
| Rail | 64px | `z-rail` so tooltips cross the sidebar |
| Sidebar | 236px (252px in Hive chat) | `z-panel` |
| Main | flexible | header, scroll area, floating composer; `z-main` |
| Drawer | 336px | optional; `z-panel` |

Every column has 12px margin from the window and its neighbors; the main column has no glass of its own. Content in the main column is 28px from its sides.

## Responsive
Under 1180px the drawer hides, under 960px the sidebar hides, under 640px the rail hides (the logo then sits in the header).

## Rules
- Hive chat is home. The app opens on it, the rail logo returns to it, and every section header has the live pill back to it.
- Sections copy Hive chat's layout: the same rail, the same glass, an Ask the hive bar at the bottom.
- Never a top navigation bar, never tabs across the top of the window.
