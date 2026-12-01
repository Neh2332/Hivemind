import { useId, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { Failed, Loading } from "@/components/LoadState";
import { PickList } from "@/components/PickList";
import { Segmented } from "@/components/Segmented";
import { PageHeader } from "@/components/shell/PageHeader";
import { timeAgo } from "@/lib/format";
import {
  APIS_PLUGIN,
  type GelatoSkills as Skills,
  type Look,
  SKILL_RE,
  SKILL_TEMPLATES,
  copyText,
  fillTemplate,
  hm,
  setupPresent,
  useGelatoSkills,
  useGelatoUi,
} from "@/lib/gelato";
import { errorText } from "@/lib/toast";
import { useApp } from "@/store";
import { Card } from "@/ui";
import { GelatoSetupNeeded, GelatoStatus, GelatoTabs, openClaude, startSetup } from "./GelatoStates";
import "./Gelato.css";
import "./GelatoSkills.css";

type Plugin = Skills["plugins"][number];
type Skill = Skills["skills"][number];
type Filter = "all" | Skill["area"];

const ENABLED_LOOK: Record<Plugin["enabled"], Look> = {
  on: { symbol: "✓", word: "On", state: "ok" },
  off: { symbol: "○", word: "Off", state: "idle" },
  unset: { symbol: "?", word: "Not set", state: "idle" },
};

const OP_LOOK: Record<Skill["ops"][number]["tier"], Look> = {
  query: { symbol: "○", word: "Read", state: "idle" },
  commit: { symbol: "●", word: "Change", state: "info" },
  delete: { symbol: "!", word: "Delete", state: "warn" },
};

const opLook = (tier: string): Look => OP_LOOK[tier as Skill["ops"][number]["tier"]] ?? { symbol: "?", word: "Unknown", state: "idle" };

const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "orders", label: "Orders" },
  { value: "setup", label: "Setup" },
  { value: "inventory", label: "Inventory" },
  { value: "quotes", label: "Quotes" },
  { value: "account", label: "Account" },
  { value: "knowledge", label: "Knowledge" },
  { value: "other", label: "Other" },
];

const UPDATE_LABELS: Record<string, string> = { "gelato-connect-apis": "APIs", "gelato-connect-product-knowledge": "Product Knowledge" };

const INSTALL_COMMANDS = ["/plugin marketplace add gelatoas/gelato-connect-skills-plugin", "/plugin install gelato-connect-setup@gelato-connect-skills"];

const skillKey = (s: Skill) => `${s.plugin}\u0000${s.name}`;

const apisOf = (data: Skills | undefined) => data?.plugins.find((p) => p.name === APIS_PLUGIN && p.present);

const readyOf = (data: Skills | undefined) => {
  const apis = apisOf(data);
  return !!apis && apis.enabled !== "off";
};

function SetupNeeded({ data }: { data: Skills }) {
  const apis = apisOf(data);
  return (
    <GelatoSetupNeeded
      plugin={{ installed: !!apis, enabled: apis?.enabled ?? "unset" }}
      problem={data.problem}
      step={
        <li>
          Or run these two commands in the Claude terminal, restart Claude and press Run setup or update:
          <pre className="gelato-commands">{INSTALL_COMMANDS.join("\n")}</pre>
        </li>
      }
      action={
        <button type="button" className="btn" onClick={() => copyText(INSTALL_COMMANDS.join("\n"), "Copied the commands")}>
          Copy commands
        </button>
      }
    />
  );
}

function updateLook(data: Skills): { look: Look; restart: boolean } {
  const u = data.update;
  if (u.restart) {
    const have = new Map(data.plugins.map((p) => [p.name, p.version]));
    const load = Object.entries(u.installed)
      .filter(([name, v]) => have.has(name) && have.get(name) !== v)
      .map(([name, v]) => `${UPDATE_LABELS[name] ?? name} ${v}`);
    return { look: { symbol: "!", word: `Restart Claude to load ${load.length ? load.join(", ") : "the update"}`, state: "warn" }, restart: true };
  }
  if (u.available.length) return { look: { symbol: "!", word: `Update available: ${u.available.join(", ")}`, state: "warn" }, restart: false };
  if (u.checked_at) return { look: { symbol: "✓", word: `Up to date (checked ${hm(u.checked_at)})`, state: "ok" }, restart: false };
  return { look: { symbol: "?", word: "Not checked yet", state: "idle" }, restart: false };
}

function Updates({ slug, data, commands }: { slug: string; data: Skills; commands: boolean }) {
  const reasonId = useId();
  const titleId = useId();
  const { look, restart } = updateLook(data);
  const setup = setupPresent(data);
  return (
    <Card as="section" className="gelato-card" aria-labelledby={titleId}>
      <div className="gelato-card-head">
        <h2 id={titleId}>Updates</h2>
        <GelatoStatus look={look} />
      </div>
      {data.catalog && (
        <p className="muted gelato-meta gelato-text">
          Operations catalog {data.catalog.version}, {data.catalog.operations} operations
        </p>
      )}
      <div className="gelato-actions">
        {restart && (
          <button type="button" className="btn" title="Open Claude (Ctrl+`)" onClick={openClaude}>
            Open Claude
          </button>
        )}
        <button type="button" className="btn" disabled={!setup} aria-describedby={setup ? undefined : reasonId} onClick={() => void startSetup(slug)}>
          Run setup or update
        </button>
      </div>
      {!setup && (
        <p id={reasonId} className="hint">
          {`Run setup or update needs the gelato-connect-setup plugin.${commands ? " Install it with the commands above." : ""}`}
        </p>
      )}
      <p className="hint">Gelato's own session-start check updates latest.json once a day.</p>
    </Card>
  );
}

function Plugins({ plugins }: { plugins: Plugin[] }) {
  const titleId = useId();
  return (
    <Card as="section" className="gelato-card" aria-labelledby={titleId}>
      <h2 id={titleId}>Plugins</h2>
      {plugins.length === 0 ? (
        <p className="muted">No Gelato Connect plugins are installed for this Claude account.</p>
      ) : (
        <ul className="gelato-rows gelato-plugins" aria-labelledby={titleId}>
          {plugins.map((p) => (
            <li key={p.key} className="gelato-plugin">
              <span className="gelato-text gelato-plugin-name">{p.name}</span>
              <span className="muted gelato-meta gelato-text">
                {p.marketplace} · {p.version}
                {p.installed_at && ` · installed ${timeAgo(p.installed_at)}`}
                {p.updated_at && ` · updated ${timeAgo(p.updated_at)}`}
              </span>
              <GelatoStatus look={ENABLED_LOOK[p.enabled] ?? ENABLED_LOOK.unset} />
              {!p.present && <GelatoStatus look={{ symbol: "✕", word: "Folder missing", state: "fail" }} />}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function SkillDetail({ skill }: { skill: Skill }) {
  const openAsk = useGelatoUi((s) => s.openAsk);
  const plain = SKILL_RE.test(skill.name);
  return (
    <div className="gelato-skill-detail">
      <h3 className="gelato-text">{skill.name}</h3>
      <p className="gelato-text muted gelato-meta">{skill.plugin}</p>
      {skill.description && <p className="gelato-text">{skill.description}</p>}
      {skill.ops.length > 0 ? (
        <div className="gelato-ops">
          <table className="table">
            <caption className="gelato-text">
              Operations of {skill.name} ({skill.ops.length})
            </caption>
            <thead>
              <tr>
                <th scope="col">Command</th>
                <th scope="col">Tier</th>
                <th scope="col">Summary</th>
              </tr>
            </thead>
            <tbody>
              {skill.ops.map((op, i) => (
                <tr key={i}>
                  <td className="gelato-text">{op.command}</td>
                  <td>
                    <GelatoStatus look={opLook(op.tier)} />
                  </td>
                  <td className="gelato-text">{op.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">This skill has no operations in the catalog.</p>
      )}
      <h4>Ask Claude with this skill</h4>
      {plain ? (
        <div className="gelato-actions">
          {SKILL_TEMPLATES.map((t) => (
            <button key={t.label} type="button" className="btn" onClick={() => openAsk({ text: fillTemplate(t, skill.name), skill: skill.name })}>
              {t.label}
            </button>
          ))}
        </div>
      ) : (
        <p className="muted">This skill's name has characters Claude can't take as a skill name, so it has no templates.</p>
      )}
      <p className="hint">Each template fills the Ask box for you to edit. Claude runs the skill's commands in the Claude terminal, and Hivemind may ask you to approve each one.</p>
    </div>
  );
}

function Browser({ skills }: { skills: Skill[] }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const q = query.trim().toLowerCase();
  const shown = skills.filter((s) => (filter === "all" || s.area === filter) && (!q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q)));
  const current = skills.find((s) => skillKey(s) === selected) ?? null;
  const titleId = useId();
  return (
    <Card as="section" className="gelato-card" aria-labelledby={titleId}>
      <h2 id={titleId}>Skills</h2>
      {skills.length === 0 ? (
        <EmptyState title="No skills found" body="The installed Gelato plugins have no skills Hivemind can read. Run setup or update, then restart Claude." />
      ) : (
        <>
          <div className="gelato-skill-tools">
            <input className="input" type="search" aria-label="Search skills" placeholder="Search skills" value={query} onChange={(e) => setQuery(e.target.value)} />
            <Segmented label="Area" options={FILTERS} value={filter} onChange={setFilter} />
          </div>
          <div className="gelato-skill-split">
            {shown.length ? (
              <PickList label="Skills" className="gelato-skill-list">
                {shown.map((s) => {
                  const key = skillKey(s);
                  return (
                    <li key={key}>
                      <button type="button" className={`pick gelato-pick ${key === selected ? "active" : ""}`} aria-current={key === selected || undefined} onClick={() => setSelected(key)}>
                        <span className="gelato-text gelato-skill-name">{s.name}</span>
                        {s.description && <span className="gelato-text muted gelato-meta gelato-skill-desc">{s.description}</span>}
                      </button>
                    </li>
                  );
                })}
              </PickList>
            ) : (
              <EmptyState title="No skills match" body="Clear the search or pick another area." />
            )}
            {current ? <SkillDetail skill={current} /> : <p className="muted gelato-skill-detail">Pick a skill to see its operations and ask Claude with it.</p>}
          </div>
        </>
      )}
    </Card>
  );
}

function Body({ slug }: { slug: string }) {
  const { data, error, refetch } = useGelatoSkills(slug);
  if (!data && error) return <Failed title="Couldn't load the Gelato skills" detail={errorText(error)} onRetry={() => void refetch()} />;
  if (!data) return <Loading what="Gelato skills" />;
  const ready = readyOf(data);
  return (
    <div className="gelato-grid">
      {!ready && <SetupNeeded data={data} />}
      <Updates slug={slug} data={data} commands={!apisOf(data)} />
      <Plugins plugins={data.plugins} />
      {ready && <Browser skills={data.skills} />}
    </div>
  );
}

function Actions() {
  const openAsk = useGelatoUi((s) => s.openAsk);
  return (
    <>
      <div className="grow" />
      <button type="button" className="btn" title="Open Claude (Ctrl+`)" onClick={openClaude}>
        Open Claude
      </button>
      <button type="button" className="btn primary" onClick={() => openAsk({ text: "" })}>
        Ask Claude…
      </button>
    </>
  );
}

export function GelatoSkills() {
  const slug = useApp((s) => s.slug);
  const { data } = useGelatoSkills(slug);
  if (!slug) return null;
  return (
    <div className="view gelato-view gelato-skills">
      <PageHeader title="Gelato skills" actions={readyOf(data) ? <Actions /> : undefined} />
      <GelatoTabs />
      <div className="view-body">
        <Body slug={slug} />
      </div>
    </div>
  );
}
