import { EmptyState } from "@/components/EmptyState";
import { Card } from "@/ui";

export function EmptyCard({ title, body, className }: { title: string; body: string; className?: string }) {
  return (
    <Card variant="outline" className={className}>
      <EmptyState title={title} body={body} />
    </Card>
  );
}
