# PlanStep
One step of a plan: round checkbox, text, owner and an optional note.

Checkbox 20px circle (16–18 in compact lists): done = `accent` fill with an `accent-ink` tick; in progress or waiting = 2px `accent` ring; to do = 1.5px `ink-ghost` ring. Text: done `#6e7075` struck through; active 500 weight; to do `ink-soft`. Owner right-aligned in caption `ink-muted`. Note pill: waiting-on-you = solid `accent` pill; other notes `bg-200` pill in `ink-muted`. Row min height 44px; the whole row is a toggle button with `aria-pressed`.
