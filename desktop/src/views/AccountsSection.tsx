import { useEffect } from "react";
import { accountLabel, addAccount, loginAccount, needsRepair, removeAccount, renameAccount, repairAccount, statusWord, switchAccount } from "@/lib/accounts";
import { useAccounts } from "@/lib/queries";
import { useApp } from "@/store";
import { Row } from "./SettingsView";

export function AccountsSection() {
  const { data, refetch } = useAccounts();
  const slug = useApp((s) => s.slug);

  useEffect(() => {
    void refetch();
  }, [refetch]);

  return (
    <div className="settings-group">
      <h3>Claude accounts</h3>
      <span className="hint">
        Each account is its own Claude Code folder with its own login. Chats, Claude&apos;s memory, plans, plugins, skills, agents and commands are shared, and every account reads your CLAUDE.md. Hivemind never reads or stores your login.
      </span>
      {data?.accounts.map((a) => {
        const active = a.name === data.active;
        const dir = a.default && data.env_override ? `${a.dir} (from CLAUDE_CONFIG_DIR)` : a.dir;
        return (
          <Row key={a.name} label={accountLabel(a)} hint={`${a.name} · ${dir}`}>
            <div className="row">
              <span className="badge" title={a.problems.join("\n")}>
                {statusWord(a, data.active)}
              </span>
              {!active && (
                <button className="btn sm primary" onClick={() => void switchAccount(a.name, slug)}>
                  Use
                </button>
              )}
              <button
                className="btn sm"
                disabled={!slug}
                title={slug ? "Opens claude auth login for this account in a terminal" : "Open a workspace first"}
                onClick={() => slug && void loginAccount(a.name, slug)}
              >
                Log in again
              </button>
              {needsRepair(a) && (
                <button className="btn sm" onClick={() => void repairAccount(a.name)}>
                  Repair
                </button>
              )}
              {!a.default && (
                <button className="btn sm" onClick={() => void renameAccount(a.name)}>
                  Rename…
                </button>
              )}
              {!a.default && (
                <button className="btn sm danger" disabled={active} title={active ? "Switch to another account first" : undefined} onClick={() => void removeAccount(a)}>
                  Remove…
                </button>
              )}
            </div>
          </Row>
        );
      })}
      <div>
        <button className="btn" onClick={() => void addAccount(slug)}>
          Add account…
        </button>
      </div>
    </div>
  );
}
