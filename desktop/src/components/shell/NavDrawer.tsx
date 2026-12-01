import { create } from "zustand";
import { Drawer } from "./Drawer";
import { Sidebar } from "./Sidebar";

export const useNavDrawer = create<{ open: boolean; setOpen: (open: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

export function NavDrawer() {
  const { open, setOpen } = useNavDrawer();
  return (
    <Drawer id="nav-drawer" side="left" open={open} onClose={() => setOpen(false)} title="Menu">
      <Sidebar embedded onNavigate={() => setOpen(false)} />
    </Drawer>
  );
}
