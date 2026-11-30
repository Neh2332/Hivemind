import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ExternalLink, LogOut, Plug } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { emit } from "@/lib/bus";
import { confirm } from "@/lib/dialogs";
import { openExternal } from "@/lib/open";
import { ghBase, useAccount } from "@/lib/scm";
import { errorText, toast } from "@/lib/toast";
import type { TerminalInfo } from "@/lib/types";

export function LinkGitHub({ slug, compact = false }: { slug: string; compact?: boolean }) {
  const qc = useQueryClient();
  const { data: account, refetch } = useAccount();
  const [waiting, setWaiting] = useState(false);

  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(async () => {
      const r = await refetch();
      if (r.data?.logged_in) {
        setWaiting(false);
        toast("success", `GitHub linked as @${r.data.user}`);
        void qc.invalidateQueries({ queryKey: ["gh-pulls"] });
        void qc.invalidateQueries({ queryKey: ["gh-repo"] });
      }
    }, 2500);
    const stop = setTimeout(() => setWaiting(false), 10 * 60 * 1000);
    return () => {
      clearInterval(t);
      clearTimeout(stop);
    };
  }, [waiting, refetch, qc]);

  const start = async (action: "login" | "logout") => {
    try {
      const info = await api().post<TerminalInfo>(`${ghBase(slug)}/auth/${action}`);
      emit("terminal:attach", info);
      if (action === "login") setWaiting(true);
      else setTimeout(() => void refetch(), 4000);
    } catch (e) {
      toast("error", "Couldn't start GitHub sign-in", errorText(e));
    }
  };

  if (!account) return <div className="spinner" />;

  if (!account.available) {
    return (
      <div className="col">
        <b>Install the GitHub CLI to link GitHub</b>
        <span className="muted">Hivemind uses GitHub's official command-line tool, gh, so your token stays in gh's own secure storage and never in Hivemind.</span>
        <div className="row">
          <button className="btn primary" onClick={() => void openExternal("https://cli.github.com")}>
            <ExternalLink size={14} /> Get gh
          </button>
          <button className="btn" onClick={() => void refetch()}>
            I've installed it
          </button>
        </div>
      </div>
    );
  }

  if (account.logged_in) {
    return compact ? (
      <span className="row" style={{ gap: 6 }}>
        <CheckCircle2 size={14} color="var(--ink-muted)" /> @{account.user || "signed in"}
      </span>
    ) : (
      <div className="row">
        <CheckCircle2 size={16} color="var(--ink-muted)" />
        <span className="grow">
          GitHub linked as <b>@{account.user}</b>
        </span>
        <button
          className="btn ghost sm"
          onClick={async () => {
            if (await confirm({ title: "Sign out of GitHub?", body: "This signs gh out on this computer, for every app that uses it.", confirmLabel: "Sign out", tone: "warning" }))
              await start("logout");
          }}
        >
          <LogOut size={13} /> Sign out
        </button>
      </div>
    );
  }

  return (
    <div className="col">
      <b>Link your GitHub account</b>
      <span className="muted">
        Sign-in runs GitHub's official gh tool in a terminal tab. It shows a one-time code and opens github.com; paste the code there and approve. Your token stays in gh's secure storage.
      </span>
      <div className="row">
        <button className="btn primary" onClick={() => void start("login")} disabled={waiting}>
          <Plug size={14} /> {waiting ? "Waiting for GitHub…" : "Link GitHub"}
        </button>
        {waiting && <div className="spinner" />}
      </div>
    </div>
  );
}
