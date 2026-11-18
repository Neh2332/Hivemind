# Drawer

The 336px glass column on the right that shows details for the selected thing.

## Anatomy
`.hv-glass.hv-drawer`: 336px (`drawer-width`), `radius-18`, padding 20 / 16 / 16, groups 18px apart, scrolls on its own.
- Top: a mono id line with the status at the right, the title (`drawer-title`, 18px 600), a mono sub-line, one plain line of facts.
- Groups, each with an `.hv-h2` label: Checks (rows of `.hv-check-row`), Plan steps, Bees, What changed, Review, Log.
- Actions pinned to the bottom with `margin-top: auto`. The main action is the one honey button; a reason shows instead when it is locked ("Merge unlocks when every check passes.").

## Rules
- Hive chat's drawer is the Hive: every bee across chats with usage meters.
- The drawer hides below 1180px (`hide-drawer-below`); its content then opens in place of the main column.
