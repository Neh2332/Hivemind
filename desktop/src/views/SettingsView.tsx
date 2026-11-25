import { PageHeader } from "@/components/shell/PageHeader";
import { Keyboard } from "lucide-react";
import { StateWord, useClaudeStatus } from "@/components/ConnectClaude";
import { Segmented } from "@/components/Segmented";
import { Switch } from "@/components/Switch";
import { api } from "@/lib/api";
import { playApproval, playPromptFinished } from "@/lib/chime";
import { confirm, useDialogs } from "@/lib/dialogs";
import { setResumeOn, useResumeSetting } from "@/lib/resume";
import { useVersion } from "@/lib/queries";
import { isHiveTheme, listThemes } from "@/lib/themes/catalog";
import notices from "../../../THIRD_PARTY_NOTICES.md?raw";
import { type MotionPref, type PanelMode, type ThemePref, ZOOM_MAX, ZOOM_MIN, useApp } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { AccountsSection } from "./AccountsSection";
import { LinkGitHub } from "./scm/LinkGitHub";
import "./SettingsView.css";

export const SETTINGS_SECTIONS = ["Appearance", "Accessibility", "Terminal", "Claude Code", "Accounts", "Notifications", "About"] as const;

const sectionId = (title: string) => `settings-${title.toLowerCase().replace(/ /g, "-")}`;

export function SettingsLinks({ linkClass }: { linkClass?: string }) {
  return (
    <ul className="settings-links">
      {SETTINGS_SECTIONS.map((title) => (
        <li key={title}>
          <a
            className={linkClass}
            href={`#${sectionId(title)}`}
            onClick={(e) => {
              e.preventDefault();
              document.getElementById(sectionId(title))?.focus();
            }}
          >
            {title}
          </a>
        </li>
      ))}
    </ul>
  );
}

export function Section({ title, children }: { title: (typeof SETTINGS_SECTIONS)[number]; children: React.ReactNode }) {
  return (
    <section>
      <h2 id={sectionId(title)} tabIndex={-1}>
        {title}
      </h2>
      <div className="card settings-card">{children}</div>
    </section>
  );
}

export function Row({ label, hint, control, children }: { label: string; hint?: string; control?: string; children: React.ReactNode }) {
  return (
    <div className="row settings-row">
      <div className="grow">
        {control ? (
          <label className="settings-label" htmlFor={control}>
            {label}
          </label>
        ) : (
          <div className="settings-label">{label}</div>
        )}
        {hint && (
          <div className="hint" id={control ? `${control}-hint` : undefined}>
            {hint}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}

const MOTION: { value: MotionPref; label: string }[] = [
  { value: "system", label: "Follow system" },
  { value: "reduce", label: "Reduce" },
  { value: "full", label: "Full" },
];

export function SettingsView() {
  const app = useApp(
    useShallow((s) => ({
      approvalChime: s.approvalChime,
      finishChime: s.finishChime,
      overflowTips: s.overflowTips,
      panelMode: s.panelMode,
      remoteControl: s.remoteControl,
      resetWidths: s.resetWidths,
      setApprovalChime: s.setApprovalChime,
      setFinishChime: s.setFinishChime,
      setOverflowTips: s.setOverflowTips,
      setPanelMode: s.setPanelMode,
      setRemoteControl: s.setRemoteControl,
      setTerminalFontSize: s.setTerminalFontSize,
      setTheme: s.setTheme,
      setThemeId: s.setThemeId,
      setUiFont: s.setUiFont,
      setCodeFont: s.setCodeFont,
      uiFont: s.uiFont,
      codeFont: s.codeFont,
      slug: s.slug,
      terminalFontSize: s.terminalFontSize,
      theme: s.theme,
      themeId: s.themeId,
      widths: s.widths,
      zoom: s.zoom,
      setZoom: s.setZoom,
      motion: s.motion,
      setMotion: s.setMotion,
      glass: s.glass,
      setGlass: s.setGlass,
      screenReader: s.screenReader,
      setScreenReader: s.setScreenReader,
    })),
  );
  const openNamed = useDialogs((s) => s.openNamed);
  const { data: claude } = useClaudeStatus();
  const claudeOk = claude?.targets.find((t) => t.target === "claude")?.ok;
  const setting = useResumeSetting();
  const resumeOn = setting.data?.on ?? true;
  const version = useVersion().data?.version;
  const zoomStep = (delta: number) => app.setZoom(app.zoom + delta);

  return (
    <div className="view">
      <PageHeader title="Settings" />
      <div className="view-body">
        <nav aria-label="On this page" className="settings-toc">
          <SettingsLinks />
        </nav>

        <Section title="Appearance">
          <Row label="Theme" control="settings-theme" hint="Night, dusk and contrast are the Hive glass themes. The rest are palettes from OpenCode.">
            <select id="settings-theme" className="select settings-field" aria-describedby="settings-theme-hint" value={app.themeId} onChange={(e) => app.setThemeId(e.target.value)}>
              {listThemes().map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </Row>
          <Row
            label="Shade"
            control="settings-shade"
            hint={`Applies to the Classic theme and the OpenCode palettes.${isHiveTheme(app.themeId) ? " Night, dusk and contrast set their own shade." : ""}`}
          >
            <select
              id="settings-shade"
              className="select settings-field"
              aria-describedby="settings-shade-hint"
              value={app.theme}
              disabled={isHiveTheme(app.themeId)}
              onChange={(e) => app.setTheme(e.target.value as ThemePref)}
            >
              <option value="dark">Dark</option>
              <option value="light">Light</option>
              <option value="system">Follow system</option>
            </select>
          </Row>
          <Switch label="Glass effects" description="See-through, blurred panes. Turn off for solid panes." checked={app.glass} onChange={app.setGlass} />
          <Row label="Motion" hint="Follow system uses the Windows animation setting.">
            <Segmented label="Motion" options={MOTION} value={app.motion} onChange={app.setMotion} />
          </Row>
          <Row label="Interface font" control="settings-ui-font" hint="A font name or list, like Inter, sans-serif. Empty uses the default.">
            <div className="row">
              <input id="settings-ui-font" className="input settings-field" aria-describedby="settings-ui-font-hint" maxLength={200} value={app.uiFont} onChange={(e) => app.setUiFont(e.target.value)} />
              <button className="btn" onClick={() => app.setUiFont("")} disabled={!app.uiFont}>
                Default
              </button>
            </div>
          </Row>
          <Row label="Code font" control="settings-code-font" hint="Used for code, diffs and the terminal. Empty uses the default.">
            <div className="row">
              <input id="settings-code-font" className="input settings-field" aria-describedby="settings-code-font-hint" maxLength={200} value={app.codeFont} onChange={(e) => app.setCodeFont(e.target.value)} />
              <button className="btn" onClick={() => app.setCodeFont("")} disabled={!app.codeFont}>
                Default
              </button>
            </div>
          </Row>
          <Row label="Panel sizes" hint="Drag the divider between a list and its details in Source control and GitHub. Hivemind remembers each one.">
            <button className="btn" onClick={() => app.resetWidths()} disabled={!Object.keys(app.widths).length}>
              Reset to default
            </button>
          </Row>
        </Section>

        <Section title="Accessibility">
          <Row label="Text size" hint="Makes everything in Hivemind bigger or smaller. Ctrl+= and Ctrl+- work from anywhere.">
            <div className="row">
              <button className="btn icon" aria-label="Zoom out (Ctrl+-)" title="Zoom out (Ctrl+-)" aria-disabled={app.zoom <= ZOOM_MIN} onClick={() => zoomStep(-0.1)}>
                −
              </button>
              <output role="status" aria-label="Text size" className="mono settings-readout">
                {Math.round(app.zoom * 100)}%
              </output>
              <button className="btn icon" aria-label="Zoom in (Ctrl+=)" title="Zoom in (Ctrl+=)" aria-disabled={app.zoom >= ZOOM_MAX} onClick={() => zoomStep(0.1)}>
                +
              </button>
              <button className="btn" aria-label="Reset zoom to 100%" onClick={() => app.setZoom(1)}>
                Reset
              </button>
            </div>
          </Row>
          <Switch
            label="Terminal screen reader mode"
            description="Turn on when you use NVDA, JAWS or Narrator. It makes the terminal slower with long output."
            checked={app.screenReader}
            onChange={app.setScreenReader}
          />
          <Switch label="Tooltips on cut-off text" description="Hover text that is cut off with ... to read all of it next to the pointer." checked={app.overflowTips} onChange={app.setOverflowTips} />
          <Row label="Help" hint="Ctrl+K opens the command palette from anywhere, even inside the terminal. Ctrl+/ lists every shortcut.">
            <button className="btn" aria-label="Keyboard shortcuts… (Ctrl+/)" title="Ctrl+/" onClick={() => openNamed("shortcuts")}>
              <Keyboard size={14} /> Keyboard shortcuts…
            </button>
          </Row>
        </Section>

        <Section title="Terminal">
          <Row label="Terminal text size">
            <div className="row">
              <button className="btn icon" onClick={() => app.setTerminalFontSize(app.terminalFontSize - 1)} aria-label="Smaller terminal text">
                −
              </button>
              <output role="status" aria-label="Terminal text size" className="mono settings-readout">
                {app.terminalFontSize}
              </output>
              <button className="btn icon" onClick={() => app.setTerminalFontSize(app.terminalFontSize + 1)} aria-label="Bigger terminal text">
                +
              </button>
            </div>
          </Row>
          <Row label="Claude panel position" control="settings-panel">
            <select id="settings-panel" className="select settings-field" value={app.panelMode} onChange={(e) => app.setPanelMode(e.target.value as PanelMode)}>
              <option value="right">Right</option>
              <option value="bottom">Bottom</option>
              <option value="hidden">Hidden</option>
            </select>
          </Row>
        </Section>

        <Section title="Claude Code">
          <Row label="claude CLI" hint={claude?.cli ?? "Looking for claude on PATH…"}>
            <StateWord ok={!!claude?.cli_found} yes="Found" no="Not found" />
          </Row>
          <Row label="Hivemind tools (MCP)" hint="Lets Claude read and update tasks, messages and memory in this app.">
            {claudeOk ? (
              <StateWord ok yes="Connected" no="Not connected" />
            ) : (
              <button className="btn primary" onClick={() => openNamed("connect-claude")}>
                Connect…
              </button>
            )}
          </Row>
          <Switch
            label="Remote Control for new chats"
            description="Start Claude with --remote-control so you can continue the chat from the Claude app on your phone or claude.ai/code. Claude keeps running on this computer."
            checked={app.remoteControl}
            onChange={app.setRemoteControl}
          />
          <Row
            label="Continue after a usage limit"
            control="settings-resume"
            hint="When Claude stops at your 5-hour or weekly limit, Hivemind waits for the reset and types continue in the Claude tab. Claude Code may continue on its own first."
          >
            <button
              id="settings-resume"
              role="switch"
              aria-checked={resumeOn}
              aria-describedby="settings-resume-hint"
              className={`btn ${resumeOn ? "primary" : ""}`}
              disabled={setting.isPending}
              onClick={() => void setResumeOn(!resumeOn)}
            >
              {resumeOn ? "On" : "Off"}
            </button>
          </Row>
        </Section>

        <Section title="Accounts">
          <AccountsSection />
          <div className="settings-group">
            <h3>GitHub</h3>
            {app.slug ? <LinkGitHub slug={app.slug} /> : <span className="muted">Open a workspace to link GitHub.</span>}
            <span className="hint">Pull requests, reviews and Actions use your own gh login. Commits, branches and pushes use your own git.</span>
          </div>
        </Section>

        <Section title="Notifications">
          <div className="row settings-row">
            <Switch label="Chime for approvals" description="Plays a short sound when Claude Code needs you to approve something." checked={app.approvalChime} onChange={app.setApprovalChime} />
            <button className="btn" aria-label="Test approval chime" onClick={() => playApproval()}>
              Test
            </button>
          </div>
          <div className="row settings-row">
            <Switch label="Chime when a prompt finishes" description="Plays a short sound when Claude finishes answering." checked={app.finishChime} onChange={app.setFinishChime} />
            <button className="btn" aria-label="Test finish chime" onClick={() => playPromptFinished()}>
              Test
            </button>
          </div>
        </Section>

        <Section title="About">
          <Row label="Third-party notices" hint="Licenses for code and palettes Hivemind includes.">
            <button className="btn" onClick={() => void confirm({ title: "Third-party notices", body: notices, confirmLabel: "Close" })}>
              Show notices…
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
  );
}
