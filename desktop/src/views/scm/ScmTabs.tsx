import type { ReactNode } from "react";
import { goToView } from "@/lib/focus";
import { type GitHubTab, useScmNav } from "@/lib/scm";
import { useApp } from "@/store";
import { SegmentedControl, type SegmentOption } from "@/ui";

interface Props<T extends string> {
  label: string;
  tabs: SegmentOption<T>[];
  value: T;
  onChange: (tab: T) => void;
  children: ReactNode;
}

export function ScmTabs<T extends string>({ label, tabs, value, onChange, children }: Props<T>) {
  return (
    <>
      <div className="scm-tabs">
        <SegmentedControl compact label={label} options={tabs} value={value} onChange={onChange} />
      </div>
      <div className="scm-body">{children}</div>
    </>
  );
}

export function GitHubTabs() {
  const view = useApp((s) => s.view);
  const tab = useScmNav((s) => s.tab);
  return (
    <div className="view-tabs">
      <SegmentedControl<"git" | GitHubTab>
        label="GitHub sections"
        value={view === "git" ? "git" : tab}
        onChange={(next) => {
          if (next !== "git") useScmNav.getState().setTab(next);
          goToView(next === "git" ? "git" : "github");
        }}
        options={[
          { value: "git", label: "Source control" },
          { value: "pulls", label: "Pull requests" },
          { value: "actions", label: "Actions" },
        ]}
      />
    </div>
  );
}
