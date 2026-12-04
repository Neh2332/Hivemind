import { type ReactNode, useId, useState } from "react";
import { clock, cancelResume, resumeChip, useResume } from "@/lib/resume";
import { errorText, toast } from "@/lib/toast";
import { Button } from "@/ui";
import { chatApi } from "./api";
import { BillingBanner } from "./BillingBanner";
import { modeLabel } from "./Pickers";
import type { ChatState } from "./types";

export const MAX_BANNERS = 3;

interface Props {
  slug: string;
  state: ChatState;
  returnFocus: () => void;
}

interface Entry {
  key: string;
  node: ReactNode;
}

function Banner({ level, symbol, word, actions, children }: { level: "error" | "warn" | "info"; symbol: string; word: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className={`chat-banner is-${level}`} role={level === "error" ? "alert" : "status"}>
      <span className="selectable">
        <span aria-hidden="true">{symbol}</span> <span className="chat-notice-word">{word}:</span> {children}
      </span>
      {actions && <span className="chat-alert-actions">{actions}</span>}
    </div>
  );
}

export function BannerStack({ slug, state, returnFocus }: Props) {
  const { data: resume } = useResume(slug);
  const [all, setAll] = useState(false);
  const [gone, setGone] = useState("");
  const listId = useId();

  const retry = async () => {
    try {
      await chatApi.retry(slug);
    } catch (e) {
      toast("error", "Couldn't restart Claude", errorText(e));
    }
  };

  const forceStop = async () => {
    try {
      await chatApi.interrupt(slug, true);
    } catch (e) {
      toast("error", "Couldn't force stop Claude", errorText(e));
    }
  };

  const entries: Entry[] = [];
  if (state.state === "error") {
    entries.push({
      key: "error",
      node: (
        <Banner
          level="error"
          symbol="✕"
          word="Error"
          actions={
            <>
              <Button size="sm" onClick={() => void retry()}>
                Retry
              </Button>
              {state.force_stop && (
                <Button size="sm" onClick={() => void forceStop()}>
                  Force stop
                </Button>
              )}
            </>
          }
        >
          {state.refused ?? state.error ?? "Claude stopped with an error."}
        </Banner>
      ),
    });
  }
  if (state.billing) entries.push({ key: "billing", node: <BillingBanner slug={slug} billing={state.billing} returnFocus={returnFocus} /> });
  const now = Date.now();
  const chip = resume ? resumeChip(resume, now) : null;
  if (resume && chip && resume.state !== "armed" && gone !== chip.text) {
    const warn = chip.cls !== "";
    entries.push({
      key: "limit",
      node: (
        <Banner
          level={warn ? "warn" : "info"}
          symbol={chip.text.charAt(0)}
          word={warn ? "Warning" : "Notice"}
          actions={
            <Button size="sm" onClick={() => (chip.cancel ? void cancelResume(slug) : setGone(chip.text))}>
              Dismiss
            </Button>
          }
        >
          {chip.text.slice(2)}
        </Banner>
      ),
    });
  }
  if (resume?.on && resume.state === "armed") {
    const when = resume.due * 1000 > now ? `at ${clock(resume.due * 1000, now)}` : "in a moment";
    entries.push({
      key: "limit",
      node: (
        <Banner
          level="info"
          symbol="↻"
          word="Notice"
          actions={
            <Button size="sm" onClick={() => void cancelResume(slug)}>
              Cancel
            </Button>
          }
        >
          Usage limit reached. Claude continues {when}.
        </Banner>
      ),
    });
  }
  if (state.restart_after_turn) {
    entries.push({
      key: "restart",
      node: (
        <Banner level="info" symbol="↻" word="Notice">
          Claude restarts after this turn to switch to {modeLabel(state.mode)} mode.
        </Banner>
      ),
    });
  }

  if (!entries.length) return null;
  const hidden = Math.max(0, entries.length - MAX_BANNERS);
  const shown = all ? entries : entries.slice(0, MAX_BANNERS);
  return (
    <div className="chat-banners" id={listId}>
      {shown.map((e) => (
        <div key={e.key}>{e.node}</div>
      ))}
      {hidden > 0 && (
        <Button size="sm" aria-expanded={all} aria-controls={listId} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `${hidden} more`}
        </Button>
      )}
    </div>
  );
}
