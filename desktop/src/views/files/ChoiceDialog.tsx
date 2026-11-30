import { useCallback } from "react";
import { create } from "zustand";
import { Modal } from "@/components/Modal";

export interface Choice<T extends string> {
  id: T;
  label: string;
  tone?: "primary" | "danger" | "default";
}

interface ChoiceRequest {
  title: string;
  body?: string;
  choices: Choice<string>[];
  tone?: "default" | "warning" | "danger";
  resolve: (id: string | null) => void;
}

const useChoice = create<{ req: ChoiceRequest | null }>(() => ({ req: null }));

export function choose<T extends string>(req: { title: string; body?: string; choices: Choice<T>[]; tone?: ChoiceRequest["tone"] }): Promise<T | null> {
  return new Promise((resolve) => {
    useChoice.getState().req?.resolve(null);
    useChoice.setState({
      req: {
        ...req,
        resolve: (id) => {
          useChoice.setState({ req: null });
          resolve(id as T | null);
        },
      },
    });
  });
}

export function closeChoice(): void {
  useChoice.getState().req?.resolve(null);
}

export function ChoiceDialog() {
  const req = useChoice((s) => s.req);
  const cancel = useCallback(() => useChoice.getState().req?.resolve(null), []);
  if (!req) return null;
  return (
    <Modal
      title={req.title}
      onClose={cancel}
      width={500}
      tone={req.tone ?? "default"}
      footer={req.choices.map((c) => (
        <button key={c.id} type="button" className={`btn ${c.tone === "primary" ? "primary" : c.tone === "danger" ? "danger" : ""}`} onClick={() => req.resolve(c.id)}>
          {c.label}
        </button>
      ))}
    >
      {req.body && <div className="selectable" style={{ color: "var(--ink-soft)", whiteSpace: "pre-wrap" }}>{req.body}</div>}
    </Modal>
  );
}
