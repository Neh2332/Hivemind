import { useId, useState } from "react";
import { useDialogs } from "@/lib/dialogs";
import { Modal } from "./Modal";
import { NAMED_DIALOGS } from "./namedDialogs";
import { NewPullRequestDialog } from "./NewPullRequest";

function ConfirmDialog() {
  const req = useDialogs((s) => s.confirm);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const inputId = useId();
  const errorId = useId();
  if (!req) return null;
  const reset = () => {
    setValue("");
    setError("");
  };
  const cancel = () => {
    reset();
    req.resolve(null);
  };
  const ok = () => {
    if (req.input && !value.trim()) {
      setError(`${req.input.label} can't be empty.`);
      return;
    }
    const v = req.input ? value : "ok";
    reset();
    req.resolve(v);
  };
  const field = {
    id: inputId,
    autoFocus: true,
    value,
    placeholder: req.input?.placeholder,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? errorId : undefined,
  };
  return (
    <Modal
      title={req.title}
      onClose={cancel}
      width={480}
      tone={req.tone === "danger" ? "danger" : req.tone === "warning" ? "warning" : "default"}
      footer={
        <>
          <button className="btn" onClick={cancel}>
            Cancel
          </button>
          <button className={`btn ${req.tone === "danger" ? "danger" : "primary"}`} onClick={ok} disabled={!!req.input && !value.trim()}>
            {req.confirmLabel ?? "OK"}
          </button>
        </>
      }
    >
      {req.body && <div className="selectable" style={{ color: "var(--ink-soft)", whiteSpace: "pre-wrap" }}>{req.body}</div>}
      {req.input && (
        <div className="field">
          <label htmlFor={inputId}>{req.input.label}</label>
          {req.input.multiline ? (
            <textarea
              className="textarea"
              {...field}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && ok()}
            />
          ) : (
            <input className="input" {...field} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === "Enter" && ok()} />
          )}
          {error && (
            <p className="modal-error" id={errorId} role="alert">
              {error}
            </p>
          )}
          {req.input.multiline && <span className="hint">Ctrl+Enter to send</span>}
        </div>
      )}
    </Modal>
  );
}

export function Dialogs() {
  const named = useDialogs((s) => s.named);
  const openNamed = useDialogs((s) => s.openNamed);
  const Named = named ? NAMED_DIALOGS[named] : null;
  const newPr = useDialogs((s) => s.newPr);
  const openNewPr = useDialogs((s) => s.openNewPr);
  return (
    <>
      <ConfirmDialog />
      {Named && <Named onClose={() => openNamed(null)} />}
      {newPr && <NewPullRequestDialog req={newPr} onClose={() => openNewPr(null)} />}
    </>
  );
}
