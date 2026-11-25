import { useQuery } from "@tanstack/react-query";
import { Archive, Globe, Plus, Tag, Trash2, Upload } from "lucide-react";
import { useState } from "react";
import { DiffView } from "@/components/DiffView";
import { SplitView } from "@/components/SplitView";
import { api } from "@/lib/api";
import { confirm, prompt } from "@/lib/dialogs";
import { GIT_KEYS, keysFor } from "@/lib/queries";
import { gitAct, gitBase, type Refs } from "@/lib/scm";
import { run } from "@/lib/toast";

export function StashTagsTab({ slug, refs, refresh }: { slug: string; refs: Refs; refresh: () => void }) {
  const [stash, setStash] = useState<string | null>(null);
  const { data: shown } = useQuery({
    queryKey: ["stash-show", slug, stash],
    queryFn: () => api().get<{ diff: string }>(`${gitBase(slug)}/stash/show?ref=${encodeURIComponent(stash!)}`),
    enabled: !!stash && refs.stashes.some((s) => s.ref === stash),
  });
  const act = async (path: string, body: unknown, success?: string) => {
    await gitAct(slug, path, body, success);
    refresh();
  };
  const del = async (path: string, failed: string, success?: string) => {
    await run(() => api().del(`${gitBase(slug)}${path}`), { ...(success ? { success } : {}), failed, invalidate: keysFor(slug, ...GIT_KEYS) });
    refresh();
  };

  return (
    <SplitView id="scm.stash">
      <div className="split-side pad col stash-side">
        <section aria-labelledby="scm-stashes">
          <h2 id="scm-stashes" className="section-title row">
            <Archive size={13} /> Stashes
          </h2>
          {refs.stashes.length === 0 && <p className="muted">No stashes. Use Stash on the Changes tab to shelve work.</p>}
          <ul className="pick-list">
            {refs.stashes.map((s) => (
              <li key={s.ref} className={`list-item stash-row ${stash === s.ref ? "active" : ""}`}>
                <button type="button" className="pick stash-open" aria-current={stash === s.ref || undefined} onClick={() => setStash(s.ref)}>
                  <span className="truncate">{s.subject}</span>
                  <span className="muted mono stash-ref">{s.ref}</span>
                </button>
                <button type="button" className="btn sm" aria-label={`Apply ${s.ref}`} onClick={() => void act("/stash/action", { ref: s.ref, action: "apply" })} title="Apply and keep the stash">
                  Apply
                </button>
                <button type="button" className="btn sm" aria-label={`Pop ${s.ref}`} onClick={() => void act("/stash/action", { ref: s.ref, action: "pop" })} title="Apply and remove the stash">
                  Pop
                </button>
                <button
                  type="button"
                  className="btn ghost icon sm"
                  aria-label={`Drop ${s.ref}`}
                  title="Drop"
                  onClick={async () => {
                    if (await confirm({ title: `Drop ${s.ref}?`, body: "The stashed changes are lost.", confirmLabel: "Drop", tone: "danger" }))
                      await act("/stash/action", { ref: s.ref, action: "drop" });
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="scm-tags">
          <div className="row section-head">
            <h2 id="scm-tags" className="section-title row grow">
              <Tag size={13} /> Tags
            </h2>
            <button
              type="button"
              className="btn sm"
              onClick={async () => {
                const name = await prompt({ title: "Tag the current commit", confirmLabel: "Create tag", input: { label: "Tag name", placeholder: "v1.0.0" } });
                if (name) await act("/tags", { name });
              }}
            >
              <Plus size={13} /> New tag
            </button>
            <button type="button" className="btn sm" onClick={() => void act("/push-tags", {})} disabled={!refs.remotes.length} title="Push all tags to the remote">
              <Upload size={13} /> Push tags
            </button>
          </div>
          {refs.tags.length === 0 && <p className="muted">No tags.</p>}
          <ul className="pick-list">
            {refs.tags.map((t) => (
              <li key={t} className="list-item ref-row">
                <span className="mono grow">{t}</span>
                <button
                  type="button"
                  className="btn ghost icon sm"
                  aria-label={`Delete tag ${t}`}
                  title="Delete tag"
                  onClick={async () => {
                    if (await confirm({ title: `Delete tag ${t}?`, body: "Only the local tag is deleted.", confirmLabel: "Delete", tone: "danger" }))
                      await del(`/tags/${encodeURIComponent(t)}`, "Couldn't delete the tag");
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="scm-remotes">
          <div className="row section-head">
            <h2 id="scm-remotes" className="section-title row grow">
              <Globe size={13} /> Remotes
            </h2>
            <button
              type="button"
              className="btn sm"
              onClick={async () => {
                const url = await prompt({ title: "Add a remote", confirmLabel: "Next", input: { label: "Repository URL", placeholder: "https://github.com/you/app.git" } });
                if (!url) return;
                const name = await prompt({ title: "Name the remote", confirmLabel: "Add remote", input: { label: "Name", placeholder: refs.remotes.length ? "upstream" : "origin" } });
                if (name) await act("/remotes", { name, url });
              }}
            >
              <Plus size={13} /> Add remote
            </button>
          </div>
          {refs.remotes.length === 0 && <p className="muted">No remotes. Add one, or create a repository on GitHub from the GitHub view.</p>}
          <ul className="pick-list">
            {refs.remotes.map((r) => (
              <li key={r.name} className="list-item ref-row">
                <b className="mono">{r.name}</b>
                <span className="muted mono truncate grow stash-ref">{r.url}</span>
                <button
                  type="button"
                  className="btn ghost icon sm"
                  aria-label={`Remove remote ${r.name}`}
                  title="Remove remote"
                  onClick={async () => {
                    if (await confirm({ title: `Remove remote ${r.name}?`, body: "Only the local link is removed. Nothing changes on the server.", confirmLabel: "Remove", tone: "danger" }))
                      await del(`/remotes/${encodeURIComponent(r.name)}`, "Couldn't remove the remote");
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>
      <div className="split-main scm-diff">{stash ? <DiffView diff={shown?.diff ?? ""} /> : <p className="scm-hint">Pick a stash to see what's in it.</p>}</div>
    </SplitView>
  );
}
