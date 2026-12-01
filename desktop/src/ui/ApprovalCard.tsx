import { useId } from "react";
import { Button } from "./Button";
import { Card } from "./Card";
import "./ApprovalCard.css";

interface Props {
  title: string;
  command?: string;
  approveLabel?: string;
  onApprove: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
  well?: boolean;
}

export function ApprovalCard({ title, command, approveLabel = "Approve", onApprove, secondaryLabel = "Deny", onSecondary, well }: Props) {
  const titleId = useId();
  return (
    <Card as="section" variant="attention" className="hm-approval" aria-labelledby={titleId}>
      <div className="hm-approval-ask">
        <span id={titleId} className="hm-approval-title">
          {title}
        </span>
        {command && <code className={well ? "hm-approval-command is-well" : "hm-approval-command"}>{command}</code>}
      </div>
      <div className="hm-approval-actions">
        <Button variant="primary" size="lg" onClick={onApprove}>
          {approveLabel}
        </Button>
        {onSecondary && (
          <Button variant="ghost" size="lg" onClick={onSecondary}>
            {secondaryLabel}
          </Button>
        )}
      </div>
    </Card>
  );
}
