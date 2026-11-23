import { PageHeader } from "@/components/shell/PageHeader";
import { CheckCircle2, CircleAlert, Keyboard, Plug, Smartphone } from "lucide-react";
import { useClaudeStatus } from "@/components/ConnectClaude";
import { api } from "@/lib/api";
import { playApproval, playPromptFinished } from "@/lib/chime";
import { confirm, useDialogs } from "@/lib/dialogs";
import { setResumeOn, useResumeSetting } from "@/lib/resume";
import { useVersion } from "@/lib/queries";
import { isHiveTheme, listThemes } from "@/lib/themes/catalog";
import notices from "../../../THIRD_PARTY_NOTICES.md?raw";
import { type PanelMode, type ThemePref, useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { AccountsSection } from "./AccountsSection";
import { LinkGitHub } from "./scm/LinkGitHub";

export function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
      <h3 className="section-title" style={{ margin: 0 }}>
        {title}
      </h3>
      {children}
    </section>
  );
}

export function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="row" style={{ alignItems: "center", gap: 16 }}>
      <div className="grow">
        <div style={{ fontWeight: 550 }}>{label}</div>
        {hint && <div className="hint">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

export function SettingsView() {
  const app = useApp(useShallow((s) => ({ approvalChime: s.approvalChime, finishChime: s.finishChime, overflowTips: s.overflowTips, panelMode: s.panelMode, remoteControl: s.remoteControl, resetWidths: s.resetWidths, setApprovalChime: s.setApprovalChime, setFinishChime: s.setFinishChime, setOverflowTips: s.setOverflowTips, setPanelMode: s.setPanelMode, setRemoteControl: s.setRemoteControl, setTerminalFontSize: s.setTerminalFontSize, setTheme: s.setTheme, setThemeId: s.setThemeId, setUiFont: s.setUiFont, setCodeFont: s.setCodeFont, uiFont: s.uiFont, codeFont: s.codeFont, slug: s.slug, terminalFontSize: s.terminalFontSize, theme: s.theme, themeId: s.themeId, widths: s.widths })));
  const openNamed = useDialogs((s) => s.openNamed);
  const { data: claude } = useClaudeStatus();
  const claudeOk = claude?.targets.find((t) => t.target === "claude")?.ok;
  const setting = useResumeSetting();
  const resumeOn = setting.data?.on ?? true;
  const version = useVersion().data?.version;

  return (
    <div className="view">
      <PageHeader title="Settings" />
      <div className="view-body">
        <div style={{ maxWidth: 760, margin: "0 auto", padding: 24, display: "flex", flexDirection: "column", gap: 16 }}>
          <AccountsSection />

          <Section title="Claude Code">
            <Row label="claude CLI" hint={claude?.cli ?? "Looking for claude on PATH…"}>
              {claude?.cli_found ? <CheckCircle2 color="var(--success)" size={18} /> : <CircleAlert color="var(--danger)" size={18} />}
            </Row>
            <Row label="Hivemind tools (MCP)" hint="Lets Claude read and update tasks, messages and memory in this app.">
              {claudeOk ? (
                <span className="badge success">connected</span>
              ) : (
                <button className="btn primary" onClick={() => openNamed("connect-claude")}>
                  <Plug size={14} /> Connect
                </button>
              )}
            </Row>
            <Row
              label="Remote Control for new chats"
              hint="Start Claude with --remote-control so you can continue the chat from the Claude app on your phone or claude.ai/code. Claude keeps running on this computer."
            >
              <button className={`btn ${app.remoteControl ? "primary" : ""}`} onClick={() => app.setRemoteControl(!app.remoteControl)}>
                <Smartphone size={14} /> {app.remoteControl ? "On" : "Off"}
              </button>
            </Row>
            <Row
              label="Continue after a usage limit"
              hint="When Claude stops at your 5-hour or weekly limit, Hivemind waits for the reset and types continue in the Claude tab. Claude Code may continue on its own first."
            >
              <button className={`btn ${resumeOn ? "primary" : ""}`} disabled={setting.isPending} onClick={() => void setResumeOn(!resumeOn)}>
                {resumeOn ? "On" : "Off"}
              </button>
            </Row>
          </Section>

          <Section title="GitHub">
            {app.slug ? <LinkGitHub slug={app.slug} /> : <span className="muted">Open a workspace to link GitHub.</span>}
            <span className="hint">Pull requests, reviews and Actions use your own gh login. Commits, branches and pushes use your own git.</span>
          </Section>

          <Section title="Appearance">
            <Row label="Theme" hint={isHiveTheme(app.themeId) ? "Night, dusk and contrast set their own shade" : undefined}>
              <select className="select" style={{ width: 180 }} value={app.theme} disabled={isHiveTheme(app.themeId)} onChange={(e) => app.setTheme(e.target.value as ThemePref)}>
                <option value="dark">Dark</option>
                <option value="light">Light</option>
                <option value="system">Follow Windows</option>
              </select>
            </Row>
            <Row label="Colour theme" hint="Night, dusk and contrast are the Hive glass themes. The rest are palettes from OpenCode.">
              <select className="select" style={{ width: 180 }} value={app.themeId} onChange={(e) => app.setThemeId(e.target.value)}>
                {listThemes().map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </Row>
            <Row label="Interface font" hint="A font name or list, like Inter, sans-serif. Empty uses the default.">
              <div className="row">
                <input className="input" style={{ width: 180 }} aria-label="Interface font" maxLength={200} value={app.uiFont} onChange={(e) => app.setUiFont(e.target.value)} />
                <button className="btn" onClick={() => app.setUiFont("")} disabled={!app.uiFont}>
                  Default
                </button>
              </div>
            </Row>
            <Row label="Code font" hint="Used for code, diffs and the terminal. Empty uses the default.">
              <div className="row">
                <input className="input" style={{ width: 180 }} aria-label="Code font" maxLength={200} value={app.codeFont} onChange={(e) => app.setCodeFont(e.target.value)} />
                <button className="btn" onClick={() => app.setCodeFont("")} disabled={!app.codeFont}>
                  Default
                </button>
              </div>
            </Row>
            <Row label="Claude panel position">
              <select className="select" style={{ width: 180 }} value={app.panelMode} onChange={(e) => app.setPanelMode(e.target.value as PanelMode)}>
                <option value="right">Right</option>
                <option value="bottom">Bottom</option>
                <option value="max">Full window</option>
                <option value="hidden">Hidden</option>
              </select>
            </Row>
            <Row label="Chime for approvals" hint="Plays a short sound when Claude Code needs you to approve something.">
              <div className="row">
                <button className="btn" onClick={() => playApproval()}>
                  Test
                </button>
                <button className={`btn ${app.approvalChime ? "primary" : ""}`} onClick={() => app.setApprovalChime(!app.approvalChime)}>
                  {app.approvalChime ? "On" : "Off"}
                </button>
              </div>
            </Row>
            <Row label="Chime when a prompt finishes" hint="Plays a short sound when Claude finishes answering.">
              <div className="row">
                <button className="btn" onClick={() => playPromptFinished()}>
                  Test
                </button>
                <button className={`btn ${app.finishChime ? "primary" : ""}`} onClick={() => app.setFinishChime(!app.finishChime)}>
                  {app.finishChime ? "On" : "Off"}
                </button>
              </div>
            </Row>
            <Row label="Panel sizes" hint="Drag the divider between a list and its details in Source control and GitHub. Hivemind remembers each one.">
              <button className="btn" onClick={() => app.resetWidths()} disabled={!Object.keys(app.widths).length}>
                Reset to default
              </button>
            </Row>
            <Row label="Tooltips on cut-off text" hint="Hover text that is cut off with ... to read all of it next to the pointer.">
              <button className={`btn ${app.overflowTips ? "primary" : ""}`} onClick={() => app.setOverflowTips(!app.overflowTips)}>
                {app.overflowTips ? "On" : "Off"}
              </button>
            </Row>
            <Row label="Terminal text size">
              <div className="row">
                <button className="btn icon" onClick={() => app.setTerminalFontSize(app.terminalFontSize - 1)} aria-label="Smaller">
                  −
                </button>
                <span className="mono" style={{ width: 28, textAlign: "center" }}>
                  {app.terminalFontSize}
                </span>
                <button className="btn icon" onClick={() => app.setTerminalFontSize(app.terminalFontSize + 1)} aria-label="Bigger">
                  +
                </button>
              </div>
            </Row>
          </Section>

          <Section title="Help">
            <Row label="Keyboard shortcuts" hint="Ctrl+K opens the command palette from anywhere, even inside the terminal.">
              <button className="btn" onClick={() => openNamed("shortcuts")}>
                <Keyboard size={14} /> Show
              </button>
            </Row>
            <Row label="Third-party notices" hint="Licenses for code and palettes Hivemind includes.">
              <button className="btn" onClick={() => void confirm({ title: "Third-party notices", body: notices, confirmLabel: "Close" })}>
                Show
              </button>
            </Row>
            <Row label="Version" hint="The Hivemind version this window is talking to.">
              <span className="mono muted">{version ? `v${version}` : "unknown"}</span>
            </Row>
            <Row label="Local server" hint="Hivemind Desktop talks to `hm serve` on this computer only (127.0.0.1) with a private token.">
              <span className="mono muted">127.0.0.1:{api().port}</span>
            </Row>
          </Section>
        </div>
      </div>
    </div>
  );
}
