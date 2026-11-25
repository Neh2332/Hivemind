import { useRef } from "react";
import { create } from "zustand";
import { goToView } from "@/lib/focus";
import { useGelatoOn } from "@/lib/gelato";
import { useRoving } from "@/lib/roving";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { SECTIONS, VIEWS } from "@/views/registry";
import { Drawer } from "./Drawer";

export const useNavDrawer = create<{ open: boolean; setOpen: (open: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

export function NavDrawer() {
  const { open, setOpen } = useNavDrawer();
  const { view, slug } = useApp(useShallow((s) => ({ view: s.view, slug: s.slug })));
  const gelatoOn = useGelatoOn(slug);
  const listRef = useRef<HTMLDivElement>(null);
  const { onKeyDown } = useRoving(listRef, { orientation: "vertical", selector: ".hv-nav" });

  return (
    <Drawer id="nav-drawer" side="left" open={open} onClose={() => setOpen(false)} title="Menu">
      <div ref={listRef} className="nav-drawer-list" onKeyDown={onKeyDown}>
        {SECTIONS.filter((s) => s.toolkit !== "gelato" || gelatoOn).map((s) => (
          <section key={s.id} aria-labelledby={`nav-drawer-${s.id}`}>
            <h3 id={`nav-drawer-${s.id}`}>{s.title}</h3>
            {VIEWS.filter((v) => v.section === s.id).map((v) => (
              <button
                key={v.id}
                type="button"
                className="hv-nav"
                aria-current={view === v.id ? "page" : undefined}
                disabled={v.needsWorkspace && !slug}
                onClick={() => {
                  setOpen(false);
                  goToView(v.id);
                }}
              >
                {v.title}
              </button>
            ))}
          </section>
        ))}
      </div>
    </Drawer>
  );
}
