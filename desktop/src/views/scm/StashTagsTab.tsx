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
  const del = async (path: string, success?: string) => {
    await run(() => api().del(`${gitBase(slug)}${path}`), { ...(success ? { success } : {}), invalidate: keysFor(slug, ...GIT_KEYS) });
    refresh();
  };

  return (
    <SplitView id="scm.stash">
      <div className="split-side pad col" style={{ gap: 20 }}>
        <section>
          <h3 className="section-title row">
            <Archive size={13} /> Stashes
          </h3>
          {refs.stashes.length === 0 && <div className="muted">No stashes. Use Stash on the Changes tab to shelve work.</div>}
          {refs.stashes.map((s) => (
            <div key={s.ref} className={`list-item ${stash === s.ref ? "active" : ""}`} onClick={() => setStash(s.ref)}>
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="truncate">{s.subject}</div>
                <div className="muted mono" style={{ fontSize: 11 }}>
                  {s.ref}
                </div>
              </div>
              <button className="btn sm" onClick={(e) => (e.stopPropagation(), void act("/stash/action", { ref: s.ref, action: "apply" }))} title="Apply and keep the stash">
                Apply
              </button>
              <button className="btn sm" onClick={(e) => (e.stopPropagation(), void act("/stash/action", { ref: s.ref, action: "pop" }))} title="Apply and remove the stash">
                Pop
              </button>
              <button
                className="btn ghost icon sm"
                title="Drop"
                onClick={async (e) => {
                  e.stopPropagation();
                  if (await confirm({ title: `Drop ${s.ref}?`, body: "The stashed changes are lost.", confirmLabel: "Drop", tone: "danger" }))
                    await act("/stash/action", { ref: s.ref, action: "drop" });
                }}
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </section>

        <section>
          <div className="row" style={{ marginBottom: 8 }}>
            <h3 className="section-title row grow" style={{ margin: 0 }}>
              <Tag size={13} /> Tags
            </h3>
            <button
              className="btn sm"
              onClick={async () => {
                const name = await prompt({ title: "Tag the current commit", confirmLabel: "Create tag", input: { label: "Tag name", placeholder: "v1.0.0" } });
                if (name) await act("/tags", { name });
              }}
            >
              <Plus size={13} /> New tag
            </button>
            <button className="btn sm" onClick={() => void act("/push-tags", {})} disabled={!refs.remotes.length} title="Push all tags to the remote">
              <Upload size={13} /> Push tags
            </button>
          </div>
          {refs.tags.length === 0 && <div className="muted">No tags.</div>}
          {refs.tags.map((t) => (
            <div key={t} className="list-item" style={{ padding: "4px 12px" }}>
              <span className="mono grow">{t}</span>
              <button
                className="btn ghost icon sm"
                title="Delete tag"
                onClick={async () => {
                  if (await confirm({ title: `Delete tag ${t}?`, body: "Only the local tag is deleted.", confirmLabel: "Delete", tone: "danger" })) await del(`/tags/${encodeURIComponent(t)}`);
                }}
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </section>

        <section>
          <div className="row" style={{ marginBottom: 8 }}>
            <h3 className="section-title row grow" style={{ margin: 0 }}>
              <Globe size={13} /> Remotes
            </h3>
            <button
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
          {refs.remotes.length === 0 && <div className="muted">No remotes. Add one, or create a repository on GitHub from the GitHub view.</div>}
          {refs.remotes.map((r) => (
            <div key={r.name} className="list-item" style={{ padding: "4px 12px" }}>
              <b className="mono">{r.name}</b>
              <span className="muted mono truncate grow" style={{ fontSize: 11 }}>
                {r.url}
              </span>
              <button
                className="btn ghost icon sm"
                title="Remove remote"
                onClick={async () => {
                  if (await confirm({ title: `Remove remote ${r.name}?`, body: "Only the local link is removed. Nothing changes on the server.", confirmLabel: "Remove", tone: "danger" }))
                    await del(`/remotes/${encodeURIComponent(r.name)}`);
                }}
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </section>
      </div>
      <div className="split-main" style={{ overflow: "auto", background: "var(--bg-sunken)" }}>
        {stash ? <DiffView diff={shown?.diff ?? ""} /> : <div className="empty">Pick a stash to see what's in it.</div>}
      </div>
    </SplitView>
  );
}
