import type { ReactNode } from "react";
import { Tabs } from "@/components/Tabs";

interface Props<T extends string> {
  label: string;
  tabs: [T, ReactNode][];
  value: T;
  onChange: (tab: T) => void;
  children: ReactNode;
}

export function ScmTabs<T extends string>(props: Props<T>) {
  return <Tabs {...props} className="scm-tabs" panelClassName="scm-body" />;
}
