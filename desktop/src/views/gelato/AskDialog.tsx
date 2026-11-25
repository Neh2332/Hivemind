import { useState } from "react";
import { Modal } from "@/components/Modal";
import { AREAS, AREA_TITLES, ASK_MAX, type AreaId, SKILL_RE, ask, useGelatoUi } from "@/lib/gelato";
import { useApp } from "@/store";
import "./Gelato.css";

export function AskDialog({ onClose }: { onClose: () => void }) {
  const slug = useApp((s) => s.slug);
  const prefill = useGelatoUi((s) => s.ask);
  const closeAsk = useGelatoUi((s) => s.closeAsk);
  const [text, setText] = useState(prefill?.text ?? "");
  const [area, setArea] = useState<AreaId | "">(prefill?.area && AREAS.includes(prefill.area) ? prefill.area : "");
  const [skill, setSkill] = useState(prefill?.skill && SKILL_RE.test(prefill.skill) ? prefill.skill : "");
  const [busy, setBusy] = useState(false);
  const ready = !!slug && !!text.trim() && !busy;

  const close = () => {
    closeAsk();
    onClose();
  };

  const send = async () => {
    if (!slug || !text.trim() || busy) return;
    setBusy(true);
    const res = await ask(slug, { text, ...(area ? { area } : {}), ...(skill ? { skill } : {}) });
    setBusy(false);
    if (res) close();
  };

  return (
    <Modal
      title="Ask Claude about Gelato"
      onClose={close}
      width={560}
      footer={
        <>
          <span className="hint gelato-ask-keys">
            Ctrl+Enter sends.
          </span>
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="button" className="btn primary" title="Send to Claude (Ctrl+Enter)" disabled={!ready} onClick={() => void send()}>
            Send to Claude
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="gelato-ask-text">What should Claude do?</label>
        <textarea
          id="gelato-ask-text"
          className="textarea gelato-ask-text"
          autoFocus
          maxLength={ASK_MAX}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && void send()}
          placeholder="Show the orders that are late today"
        />
        <span className="hint">Claude reads Gelato with the installed skills. A change comes back as a draft for you to confirm.</span>
      </div>
      <div className="field">
        <label htmlFor="gelato-ask-area">Area (optional)</label>
        <select id="gelato-ask-area" className="select" value={area} onChange={(e) => setArea(e.target.value as AreaId | "")}>
          <option value="">Any area</option>
          {AREAS.map((a) => (
            <option key={a} value={a}>
              {AREA_TITLES[a]}
            </option>
          ))}
        </select>
      </div>
      {skill && (
        <p className="gelato-chip">
          <span>Skill: {skill}</span>
          <button type="button" className="btn ghost sm" onClick={() => setSkill("")}>
            Remove skill
          </button>
        </p>
      )}
    </Modal>
  );
}
