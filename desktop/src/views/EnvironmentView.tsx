import { PageHeader } from "@/components/shell/PageHeader";
import { EmptyCard } from "./EmptyCard";
import "./pages.css";

export function EnvironmentView() {
  return (
    <div className="view">
      <PageHeader title="Environment" />
      <div className="view-body wide pg-stack">
        <EmptyCard title="No environment variables" body="Hivemind doesn't read environment files." />
      </div>
    </div>
  );
}
