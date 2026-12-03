import { Button } from "@/ui";
import { errorText, toast } from "@/lib/toast";
import { chatApi } from "./api";
import type { ChatState } from "./types";

interface Props {
  slug: string;
  billing: NonNullable<ChatState["billing"]>;
  returnFocus: () => void;
}

const LOOK = {
  spend_limit: { level: "error", symbol: "✕", word: "Error" },
  extra_usage: { level: "warn", symbol: "!", word: "Warning" },
} as const;

export function BillingBanner({ slug, billing, returnFocus }: Props) {
  const look = LOOK[billing.kind] ?? LOOK.extra_usage;
  const dismiss = async () => {
    try {
      await chatApi.billingDismiss(slug);
    } catch (e) {
      toast("error", "Couldn't dismiss the notice", errorText(e));
    }
    returnFocus();
  };
  return (
    <div className={`chat-banner is-${look.level}`} role={look.level === "error" ? "alert" : "status"}>
      <span className="selectable">
        <span aria-hidden="true">{look.symbol}</span> <span className="chat-notice-word">{look.word}:</span> {billing.text}
      </span>
      <Button size="sm" onClick={() => void dismiss()}>
        Dismiss
      </Button>
    </div>
  );
}
