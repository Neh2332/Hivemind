const PANES = [".hm-sidebar", "#main", "#claude-terminal", ".mini-composer"];

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]';

function shown(el: Element): boolean {
  for (let n: Element | null = el; n; n = n.parentElement) {
    if (n.hasAttribute("hidden") || n.hasAttribute("inert")) return false;
    const s = getComputedStyle(n);
    if (s.display === "none" || s.visibility === "hidden") return false;
  }
  return true;
}

function focusPane(pane: HTMLElement): void {
  const target = [...pane.querySelectorAll<HTMLElement>(FOCUSABLE)].find((el) => el.tabIndex >= 0 && shown(el));
  if (target) {
    target.focus();
    return;
  }
  if (!pane.hasAttribute("tabindex")) pane.tabIndex = -1;
  pane.focus();
}

export function cyclePane(step: 1 | -1): void {
  if (document.querySelector(".modal-backdrop, .cb-backdrop")) return;
  const active = document.activeElement;
  if (active?.closest('[aria-modal="true"]')) return;
  const panes = PANES.map((s) => document.querySelector<HTMLElement>(s)).filter((el): el is HTMLElement => !!el && shown(el));
  if (!panes.length) return;
  const at = panes.findIndex((p) => p.contains(active));
  const next = at < 0 ? (step > 0 ? 0 : panes.length - 1) : (at + step + panes.length) % panes.length;
  focusPane(panes[next]);
}
