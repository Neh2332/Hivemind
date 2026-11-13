import { ExternalLink, GitPullRequest, ListChecks, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { emit } from "@/lib/bus";
import type { NewPrRequest } from "@/lib/dialogs";
import { openExternal } from "@/lib/open";
import { ghBase, useAccount, useCompare, useRefs, useRepo } from "@/lib/scm";
import { errorText, toast } from "@/lib/toast";
import { useApp } from "@/store";
import { LinkGitHub } from "@/views/scm/LinkGitHub";
import { Modal } from "./Modal";

export function NewPullRequestDialog({ req, onClose }: { req: NewPrRequest; onClose: () => void }) {
  const slug = useApp((s) => s.slug)!;
  const { data: account } = useAccount();
  const { data: refs } = useRefs(slug);
  const { data: repo } = useRepo(slug);
  const local = (refs?.branches ?? []).filter((b) => !b.remote);
  const [head, setHead] = useState(req.head ?? refs?.current ?? "");
  const [base, setBase] = useState(req.base ?? "");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (!base && repo?.repo?.default_branch) setBase(repo.repo.default_branch);
    else if (!base && local.some((b) => b.name === "main")) setBase("main");
  }, [repo, base, local]);
  useEffect(() => {
    if (!head && refs?.current) setHead(refs.current);
  }, [refs, head]);

  const { data: preview } = useCompare(slug, base, head);

  useEffect(() => {
    if (touched || !preview || preview.error) return;
    if (preview.commits.length === 1) setTitle(preview.commits[0].subject);
    else if (head) setTitle(head.replace(/^(feature|fix|chore|hivemind)\//, "").replace(/[-_]/g, " ").replace(/^\w/, (c) => c.toUpperCase()));
  }, [preview, head, touched]);

  const fillFromCommits = () => {
    if (!preview) return;
    setBody(preview.commits.map((c) => `- ${c.subject}`).reverse().join("\n"));
  };

  const create = async () => {
    setBusy(true);
    try {
      const res = await api().post<{ url: string; message: string }>(`${ghBase(slug)}/pulls`, { title: title.trim(), body, base, head, draft, push: true });
      toast("success", "Pull request opened", res.url || undefined);
      onClose();
      if (res.url) void openExternal(res.url);
    } catch (e) {
      toast("error", "Couldn't open the pull request", errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (account && !account.logged_in) {
    return (
      <Modal title="Open a pull request" onClose={onClose} width={520}>
        <LinkGitHub slug={slug} />
      </Modal>
    );
  }

  return (
    <Modal
      title={
        <span className="row">
          <GitPullRequest size={16} color="var(--accent)" /> Open a pull request{repo?.repo ? <span className="muted"> on {repo.repo.name}</span> : null}
        </span>
      }
      onClose={onClose}
      width={720}
      footer={
        <>
          <label className="row muted" style={{ marginRight: "auto", cursor: "pointer" }}>
            <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> Open as draft
          </label>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !title.trim() || !head || !base || head === base} onClick={() => void create()}>
            {busy ? "Opening…" : draft ? "Open draft" : "Open pull request"}
          </button>
        </>
      }
    >
      <div className="row" style={{ gap: 10 }}>
        <div className="field grow">
          <label>Merge into (base)</label>
          <select className="select" value={base} onChange={(e) => setBase(e.target.value)}>
            <option value="">Pick a branch</option>
            {local.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
          </select>
        </div>
        <span style={{ marginTop: 22 }}>←</span>
        <div className="field grow">
          <label>From (your branch)</label>
          <select className="select" value={head} onChange={(e) => setHead(e.target.value)}>
            {local.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
                {b.upstream ? "" : "  (will be published)"}
              </option>
            ))}
          </select>
        </div>
      </div>
      {preview && !preview.error && (
        <div className="hint row">
          <ListChecks size={13} /> {preview.commits.length} commit{preview.commits.length === 1 ? "" : "s"}, {preview.files.length} file{preview.files.length === 1 ? "" : "s"} changed
          {preview.commits.length === 0 && <span style={{ color: "var(--warning)" }}> · nothing to merge yet</span>}
        </div>
      )}
      <div className="field">
        <label>Title</label>
        <input className="input" value={title} onChange={(e) => (setTitle(e.target.value), setTouched(true))} placeholder="Add dark mode to settings" />
      </div>
      <div className="field">
        <div className="row">
          <label className="grow" style={{ fontSize: 12, fontWeight: 600, color: "var(--text-2)" }}>
            Description
          </label>
          <button className="btn ghost sm" onClick={fillFromCommits} disabled={!preview?.commits.length}>
            Fill from commits
          </button>
          <button
            className="btn ghost sm"
            onClick={() => {
              emit("terminal:send", { text: `Write a pull request description (what changed, why, how to test) for the commits on ${head} that aren't on ${base}. Only print the description.`, submit: true });
              toast("info", "Asked Claude", "Paste its description here when it's done.");
            }}
          >
            <Sparkles size={12} /> Ask Claude
          </button>
        </div>
        <textarea className="textarea" style={{ minHeight: 160 }} value={body} onChange={(e) => setBody(e.target.value)} placeholder={"## What\n\n## Why\n\n## How to test"} />
        <span className="hint">Markdown works. Hivemind runs your own gh to open it, so it's posted as you.</span>
      </div>
      {repo?.repo?.url && (
        <button className="btn ghost sm" style={{ alignSelf: "flex-start" }} onClick={() => void openExternal(repo.repo!.url)}>
          <ExternalLink size={12} /> {repo.repo.url}
        </button>
      )}
    </Modal>
  );
}
