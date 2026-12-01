import { PageHeader } from "@/components/shell/PageHeader";
import { Card } from "@/ui";
import { EmptyCard } from "./EmptyCard";
import { NotificationRows } from "./SettingsView";
import "./pages.css";

export function NotificationsView() {
  return (
    <div className="view">
      <PageHeader title="Notifications" />
      <div className="view-body wide pg-stack">
        <Card as="section" aria-labelledby="notifications-desktop" className="pg-card">
          <h2 id="notifications-desktop" className="pg-title">
            Tell me on this computer when…
          </h2>
          <NotificationRows />
        </Card>
        <div className="pg-grid">
          <EmptyCard title="Recent notifications" body="Hivemind doesn't keep a list of past notifications. Toasts disappear after a few seconds." />
          <EmptyCard title="Phone and email" body="Phone and email notifications aren't available yet." />
        </div>
      </div>
    </div>
  );
}
