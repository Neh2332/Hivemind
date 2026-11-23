import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { SECTIONS, VIEWS, sectionOf } from "@/views/registry";
import { Menu } from "../Menu";
import { ShellAlerts } from "./ShellAlerts";

function ViewsMenu() {
  const { view, slug, setView } = useApp(useShallow((s) => ({ view: s.view, slug: s.slug, setView: s.setView })));
  const section = sectionOf(view);
  const siblings = VIEWS.filter((v) => v.section === section && (slug || !v.needsWorkspace));
  if (siblings.length < 2) return null;
  const title = SECTIONS.find((s) => s.id === section)?.title ?? "Views";
  return (
    <span className="views-menu">
      <Menu
        align="left"
        className="btn ghost sm"
        title={`Views in ${title}`}
        trigger={
          <>
            {title} <ChevronDown size={13} />
          </>
        }
        items={siblings.map((v) => ({ label: v.title, checked: v.id === view, onClick: () => setView(v.id) }))}
      />
    </span>
  );
}

export function PageHeader({ title, actions }: { title: string; actions?: ReactNode }) {
  return (
    <>
      <div className="view-header">
        <h1>{title}</h1>
        <ViewsMenu />
        {actions}
      </div>
      <ShellAlerts />
    </>
  );
}
