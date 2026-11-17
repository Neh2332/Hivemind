import { GitBranch, GitPullRequest, MoreHorizontal, Plus } from "lucide-react";
import { useState } from "react";
import { Menu, type MenuItem } from "@/components/Menu";
import { confirm, prompt } from "@/lib/dialogs";
import { trackWords } from "@/lib/gitsync";
import { type Branch, gitAct, type Refs } from "@/lib/scm";

interface Props {
  slug: string;
  refs: Refs;
  refresh: () => void;
  onHistory: (ref: string) => void;
  onCompare: (base: string, head: string) => void;
  onPullRequest: (head: string) => void;
}

export function BranchesTab({ slug, refs, refresh, onHistory, onCompare, onPullRequest }: Props) {
  const [filter, setFilter] = useState("");
  const act = async (path: string, body: unknown, success?: string) => {
    await gitAct(slug, path, body, success);
    refresh();
  };
  const current = refs.current;
  const match = (b: Branch) => !filter || b.name.toLowerCase().includes(filter.toLowerCase());
  const local = refs.branches.filter((b) => !b.remote && match(b));
  const remote = refs.branches.filter((b) => b.remote && match(b));

  const newBranch = async () => {
    const name = await prompt({ title: `New branch from ${current || "HEAD"}`, confirmLabel: "Create and switch", input: { label: "Branch name", placeholder: "feature/settings-page" } });
    if (name) await act("/branch", { name, switch: true });
  };

  const items = (b: Branch): MenuItem[] => {
    const isCur = b.current;
    const short = b.remote ? b.name.split("/").slice(1).join("/") : b.name;
    return [
      { label: "Switch to this branch", hidden: isCur, onClick: () => void act("/checkout", { name: b.name }, `Switched to ${short}.`) },
      { label: "View history", onClick: () => onHistory(b.name) },
      { label: `Compare with ${current}`, hidden: isCur || !current, onClick: () => onCompare(current, b.name) },
      { label: "Open a pull request", icon: <GitPullRequest size={13} />, hidden: b.remote, onClick: () => onPullRequest(b.name) },
      { divider: true, label: "" },
      {
        label: `Merge into ${current}`,
        hidden: isCur || !current,
        onClick: async () => {
          if (await confirm({ title: `Merge ${b.name} into ${current}?`, confirmLabel: "Merge" })) await act("/merge", { ref: b.name });
        },
      },
      {
        label: `Rebase ${current} onto this`,
        hidden: isCur || !current,
        onClick: async () => {
          if (await confirm({ title: `Rebase ${current} onto ${b.name}?`, body: "Your commits are replayed on top of it. Don't rebase commits you've already shared.", confirmLabel: "Rebase", tone: "warning" }))
            await act("/rebase", { ref: b.name });
        },
      },
      { label: "Publish (push and track)", hidden: !isCur || (!!b.upstream && !b.track.includes("gone")), onClick: () => void act("/publish", {}) },
      { divider: true, label: "" },
      {
        label: "Rename…",
        hidden: b.remote,
        onClick: async () => {
          const name = await prompt({ title: `Rename ${b.name}`, confirmLabel: "Rename", input: { label: "New name", placeholder: b.name } });
          if (name) await act("/branch/rename", { old: b.name, new: name });
        },
      },
      {
        label: b.remote ? "Delete on the remote…" : "Delete…",
        danger: true,
        hidden: isCur,
        onClick: async () => {
          const ok = await confirm({
            title: b.remote ? `Delete ${short} on ${b.name.split("/")[0]}?` : `Delete ${b.name}?`,
            body: b.remote ? "The branch is removed from the remote for everyone." : "Git refuses if it has commits that aren't merged anywhere. Use force delete for those.",
            confirmLabel: "Delete",
            tone: "danger",
          });
          if (ok) await act("/branch/delete", { name: b.name });
        },
      },
      {
        label: "Force delete (lose unmerged commits)…",
        danger: true,
        hidden: isCur || b.remote,
        onClick: async () => {
          if (await confirm({ title: `Force delete ${b.name}?`, body: "Commits only on this branch are lost.", confirmLabel: "Force delete", tone: "danger" }))
            await act("/branch/delete", { name: b.name, force: true });
        },
      },
    ];
  };

  const track = (b: Branch) => trackWords(b.track, b.upstream, b.remote);

  const row = (b: Branch) => (
    <tr key={b.name} className="clickable" onDoubleClick={() => !b.current && void act("/checkout", { name: b.name })}>
      <td>
        <div className="row" style={{ gap: 6 }}>
          <GitBranch size={13} style={{ color: b.current ? "var(--accent)" : "var(--muted)" }} />
          <b className="mono" style={{ fontWeight: b.current ? 700 : 500 }}>
            {b.name}
          </b>
          {b.current && <span className="badge accent">current</span>}
        </div>
      </td>
      <td className="muted mono" style={{ fontSize: 12 }}>
        {b.upstream} {track(b) && <span className={`badge ${track(b).startsWith("✓") ? "success" : "warning"}`}>{track(b)}</span>}
      </td>
      <td className="truncate" style={{ maxWidth: 360 }}>
        {b.subject}
      </td>
      <td className="muted" style={{ whiteSpace: "nowrap" }}>
        {b.date}
      </td>
      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
        {!b.current && (
          <button className="btn sm" onClick={() => void act("/checkout", { name: b.name })}>
            Switch
          </button>
        )}{" "}
        <Menu trigger={<MoreHorizontal size={14} />} items={items(b)} />
      </td>
    </tr>
  );

  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
      <div className="toolbar">
        <input className="input" style={{ width: 260 }} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter branches" />
        <div className="grow" />
        <span className="hint">Double-click a branch to switch to it.</span>
        <button className="btn primary" onClick={() => void newBranch()}>
          <Plus size={14} /> New branch
        </button>
      </div>
      <div style={{ flex: 1, overflow: "auto" }}>
        <table className="table">
          <thead>
            <tr>
              <th>Branch</th>
              <th>Tracks</th>
              <th>Last commit</th>
              <th>When</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {local.map(row)}
            {remote.length > 0 && (
              <tr>
                <td colSpan={5} className="section-title" style={{ paddingTop: 16 }}>
                  Remote branches
                </td>
              </tr>
            )}
            {remote.map(row)}
          </tbody>
        </table>
      </div>
    </div>
  );
}
