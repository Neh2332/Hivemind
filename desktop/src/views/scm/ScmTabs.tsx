import type { ReactNode } from "react";
import { goToView } from "@/lib/focus";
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

export function GitHubTabs({ value }: { value: "git" | "github" }) {
  return (
    <div className="view-tabs">
      <SegmentedControl<"git" | "github">
        label="GitHub sections"
        value={value}
        onChange={goToView}
        options={[
          { value: "git", label: "Source control" },
          { value: "github", label: "Pull requests and Actions" },
        ]}
      />
    </div>
  );
}
