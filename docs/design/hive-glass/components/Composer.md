# Composer

The main input of Hive chat: a glass box with the prompt, mode, options, model, effort, context and send.

## Anatomy
- Box (`.hv-glass.hv-composer`): `radius-20`, padding 12 / 12 / 10 / 16, max 800px.
- Chips row (only when there are chips): "To <bee>" target chip (`.hv-removable.is-target`, honey) and one removable chip per option that is on (Auto-accept edits, Extended thinking, Web search, Background, Review required).
- Text area: `composer` type (15.5px / 1.55), 48 to 160 px tall, no border, `ink-faint` placeholder.
- Toolbar (`.hv-composer-bar`):
  - Mode segment (`.hv-seg`): Ask, Plan, Build. The selected mode is a solid `honey` pill with `on-honey` text.
  - Options (`.hv-tool`): sliders icon and "Options · N".
  - Spacer.
  - Model (`.hv-tool`): name and chevron, opens the model Menu.
  - Effort (`.hv-tool`): four-bar meter (`.hv-effort`) and the level, opens the effort Menu.
  - Context ring (`.hv-ctx`, 22px, `--pct`).
  - Send (`.hv-send`, 36px, `radius-12`): `honey` with the send arrow; `honey-pending` and disabled while empty.

## Placeholders by mode
- Ask: "Ask anything about this workspace. Nothing gets changed."
- Plan: "Describe the change. You get a plan to approve first."
- Build: "Describe what to build. The Manager splits it across bees."

## Keys
Enter sends, Shift+Enter adds a line, Shift+Tab cycles modes, `/` opens slash commands, Esc closes menus.

## Rules
- Focus: border `honey-focus` and `shadow-composer-focus`. Never an outline on the text area itself.
- The composer floats at the bottom of the main column over a fade (`.hv-composer-fade`: 36px top padding, transparent to `fade` at 50%).
- Menus open upward, right-aligned, 10px above the composer.
