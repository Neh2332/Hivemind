import { ChevronDown } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { goToView, useMainFocus } from "@/lib/focus";
import { useOverview } from "@/lib/queries";
import { useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { VIEWS, groupMeta, groupOf, viewMeta } from "@/views/registry";
import { Menu } from "../Menu";
import { ShellAlerts } from "./ShellAlerts";

function ViewsMenu() {
  const { view, slug } = useApp(useShallow((s) => ({ view: s.view, slug: s.slug })));
  const group = groupOf(view);
  const siblings = VIEWS.filter((v) => group && v.group === group && (slug || !v.needsWorkspace));
  if (!group || siblings.length < 2) return null;
  const title = groupMeta(group).title;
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
        items={siblings.map((v) => ({ label: v.title, checked: v.id === view, onClick: () => goToView(v.id) }))}
      />
    </span>
  );
}

function Breadcrumb() {
  const { view, slug, setPalette } = useApp(useShallow((s) => ({ view: s.view, slug: s.slug, setPalette: s.setPalette })));
  const { data: ov } = useOverview(slug);
  const meta = viewMeta(view);
  const group = meta.group ? groupMeta(meta.group) : undefined;
  return (
    <nav aria-label="Breadcrumb" className="crumbs">
      <ol>
        {meta.needsWorkspace && slug && (
          <li>
            <button type="button" className="crumb" title="Switch workspace (Ctrl+O)" onClick={() => setPalette("workspaces")}>
              {ov?.workspace.name ?? slug}
            </button>
          </li>
        )}
        <li>
          <button type="button" className="crumb" onClick={() => goToView(group?.firstView ?? meta.id)}>
            {group?.title ?? meta.title}
          </button>
        </li>
      </ol>
    </nav>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  const view = useApp((s) => s.view);
  const heading = useRef<HTMLHeadingElement>(null);
  useMainFocus(heading);
  return (
    <>
      <header className="view-header">
        <div className="view-head">
          <Breadcrumb />
          <div className="view-title-row">
            <h1 ref={heading} tabIndex={-1}>
              {title}
            </h1>
            <ViewsMenu />
          </div>
          <p className="view-desc">{subtitle ?? viewMeta(view).description}</p>
        </div>
        {actions && <div className="view-actions">{actions}</div>}
      </header>
      <ShellAlerts />
    </>
  );
}
