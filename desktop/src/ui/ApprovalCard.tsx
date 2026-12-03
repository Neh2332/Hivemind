import { type ReactNode, useId } from "react";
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
  tertiaryLabel?: string;
  onTertiary?: () => void;
  disabled?: boolean;
  children?: ReactNode;
  well?: boolean;
}

export function ApprovalCard({ title, command, approveLabel = "Approve", onApprove, secondaryLabel = "Deny", onSecondary, tertiaryLabel, onTertiary, disabled, children, well }: Props) {
  const titleId = useId();
  return (
    <Card as="section" variant="attention" className="hm-approval" aria-labelledby={titleId}>
      <div className="hm-approval-ask">
        <span id={titleId} className="hm-approval-title">
          {title}
        </span>
        {command && <code className={well ? "hm-approval-command is-well" : "hm-approval-command"}>{command}</code>}
      </div>
      {children}
      <div className="hm-approval-actions">
        <Button variant="primary" size="lg" disabled={disabled} onClick={onApprove}>
          {approveLabel}
        </Button>
        {onSecondary && (
          <Button variant="ghost" size="lg" disabled={disabled} onClick={onSecondary}>
            {secondaryLabel}
          </Button>
        )}
        {onTertiary && (
          <Button variant="ghost" size="lg" disabled={disabled} onClick={onTertiary}>
            {tertiaryLabel}
          </Button>
        )}
      </div>
    </Card>
  );
}
