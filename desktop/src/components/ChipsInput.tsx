import { X } from "lucide-react";
import { useId, useState } from "react";

interface Props {
  label: string;
  values: string[];
  onChange: (values: string[]) => void;
  suggestions: string[];
  placeholder?: string;
  validate?: (value: string) => string | null | undefined;
}

export function ChipsInput({ label, values, onChange, suggestions, placeholder, validate }: Props) {
  const id = useId();
  const [text, setText] = useState("");
  const [error, setError] = useState("");

  const add = () => {
    const pieces = [...new Set(text.split(",").map((p) => p.trim()).filter(Boolean))];
    if (!pieces.length) return;
    for (const p of pieces) {
      const bad = validate?.(p);
      if (bad) {
        setError(bad);
        return;
      }
    }
    const fresh = pieces.filter((p) => !values.includes(p));
    if (fresh.length) onChange([...values, ...fresh]);
    setText("");
    setError("");
  };

  return (
    <div className="field chips">
      <label htmlFor={id}>{label}</label>
      {values.length > 0 && (
        <div className="chip-list">
          {values.map((v) => (
            <span key={v} className="chip">
              {v}
              <button type="button" className="chip-x" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((x) => x !== v))}>
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="row">
        <input
          id={id}
          className="input"
          list={`${id}-list`}
          value={text}
          placeholder={placeholder}
          aria-invalid={!!error}
          onChange={(e) => {
            setText(e.target.value);
            setError("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              add();
            }
          }}
        />
        <datalist id={`${id}-list`}>
          {suggestions
            .filter((s) => !values.includes(s))
            .map((s) => (
              <option key={s} value={s} />
            ))}
        </datalist>
        <button type="button" className="btn" disabled={!text.trim()} onClick={add}>
          Add
        </button>
      </div>
      {error && (
        <div className="hint chip-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
