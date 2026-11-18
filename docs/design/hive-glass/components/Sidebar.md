# Sidebar

The 236px glass column next to the rail that holds a section's views, filters and short help.

## Anatomy
- `.hv-glass.hv-side`: 236px (`sidebar-width`; 252px `chat-sidebar-width` in Hive chat), `radius-18`, padding 16 / 10 / 12, rows 2px apart.
- Head (`.hv-side-head`): section name in 15px 600 with −0.01em tracking, and one 12px line in `ink-faint` (the repo, the scope, "Home").
- Rows (`.hv-nav`): 36px min height, `radius-11`, label left, a mono count right. Two-line rows put a 11.5px hint under the label.
- Foot (`.hv-side-foot`): pushed to the bottom with a `line-soft` rule; one or two sentences of help in `ink-muted`.

## States
- Hover: `fill-hover`, text `ink`.
- Selected (`aria-pressed="true"` for a filter, `aria-current="page"` for a link): `fill-selected` with a `line-selected` border.
- A count that means trouble turns `fail` (`.hv-count.is-fail`).

## Rules
- Hive chat's sidebar lists chats with a status symbol on each; sections list views or filters. Never both.
- Keep the foot to plain safety or how-it-works text ("Push, merge and branch switches always ask you first.").
- The sidebar hides below 960px (`hide-sidebar-below`).
