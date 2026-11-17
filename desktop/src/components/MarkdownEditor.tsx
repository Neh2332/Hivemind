import { useId, useState } from "react";
import { Markdown } from "./Markdown";

interface Props {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  minHeight?: number;
  onSubmit?: () => void;
  autoFocus?: boolean;
}

export function MarkdownEditor({ label, value, onChange, placeholder, minHeight = 110, onSubmit, autoFocus }: Props) {
  const id = useId();
  const [preview, setPreview] = useState(false);
  return (
    <div className="md-editor">
      <div className="md-head">
        {preview ? <span className="md-label">{label}</span> : <label htmlFor={id}>{label}</label>}
        <div className="md-tabs">
          <button type="button" className="btn ghost sm" aria-pressed={!preview} onClick={() => setPreview(false)}>
            Write
          </button>
          <button type="button" className="btn ghost sm" aria-pressed={preview} onClick={() => setPreview(true)}>
            Preview
          </button>
        </div>
      </div>
      {preview ? (
        <div className="md-preview selectable" style={{ minHeight }}>
          {value.trim() ? <Markdown text={value} /> : <span className="muted">Nothing to preview.</span>}
        </div>
      ) : (
        <textarea
          id={id}
          className="textarea"
          style={{ minHeight }}
          value={value}
          placeholder={placeholder}
          autoFocus={autoFocus}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (onSubmit && e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              onSubmit();
            }
          }}
        />
      )}
      <div className="hint">Markdown works.</div>
    </div>
  );
}
