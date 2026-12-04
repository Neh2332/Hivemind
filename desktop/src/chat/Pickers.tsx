import { ChevronDown, ChevronsUpDown } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, useEffect, useId, useRef, useState, type WheelEvent } from "react";
import { Menu } from "@/components/Menu";
import { confirm } from "@/lib/dialogs";
import { useOverlay } from "@/lib/overlays";
import { errorText, toast } from "@/lib/toast";
import { Button } from "@/ui";
import { chatApi, type PermissionMode } from "./api";

export const MODELS = [
  { id: "opus", label: "Opus" },
  { id: "sonnet", label: "Sonnet" },
  { id: "haiku", label: "Haiku" },
];

export const MODES: { id: PermissionMode; label: string; hint: string }[] = [
  { id: "default", label: "Default", hint: "Hivemind's rules and approvals" },
  { id: "acceptEdits", label: "Accept edits", hint: "File edits need no approval" },
  { id: "plan", label: "Plan", hint: "Claude plans before it changes anything" },
  { id: "auto", label: "Auto", hint: "Claude Code decides, Hivemind steps back" },
  { id: "bypassPermissions", label: "Bypass", hint: "No permission checks at all" },
];

export const FULL_CONTROL_TEXT = "Claude Code decides on its own in this mode, and Hivemind will not block or ask. Events are still logged. Stop still works.";
export const BYPASS_RESTART_TEXT = "Claude restarts to enter bypass mode.";

export const modeLabel = (id: string) => MODES.find((m) => m.id === id)?.label ?? id;
const modelLabel = (id: string) => MODELS.find((m) => m.id === id)?.label ?? (id || "Model");

export async function chooseMode(slug: string, mode: PermissionMode, current: string, connected: boolean): Promise<void> {
  if (mode === current) return;
  if (mode === "auto" || mode === "bypassPermissions") {
    const restart = mode === "bypassPermissions" && connected;
    const ok = await confirm({
      title: `Switch to ${modeLabel(mode)} mode?`,
      body: restart ? `${FULL_CONTROL_TEXT}\n\n${BYPASS_RESTART_TEXT}` : FULL_CONTROL_TEXT,
      confirmLabel: `Use ${modeLabel(mode)} mode`,
      tone: "warning",
    });
    if (!ok) return;
  }
  try {
    await chatApi.setMode(slug, mode);
  } catch (e) {
    toast("error", "Couldn't change the mode", errorText(e));
  }
}

export async function chooseModel(slug: string, model: string, current: string): Promise<void> {
  if (model === current) return;
  try {
    await chatApi.setModel(slug, model);
  } catch (e) {
    toast("error", "Couldn't change the model", errorText(e));
  }
}

interface ModelProps {
  slug: string;
  model: string;
}

export function ModelPicker({ slug, model }: ModelProps) {
  return (
    <span className="composer-picker-slot" data-picker="model">
      <Menu
        side="down"
        align="right"
        className="chat-model-chip"
        title="Model"
        trigger={
          <>
            <span className="sr-only">Model:</span>{" "}
            {modelLabel(model)}
            <ChevronDown size={14} aria-hidden="true" />
          </>
        }
        items={MODELS.map((m) => ({ label: m.label, checked: m.id === model, onClick: () => void chooseModel(slug, m.id, model) }))}
      />
    </span>
  );
}

interface ModeProps {
  slug: string;
  mode: string;
  connected: boolean;
}

export function ModePicker({ slug, mode, connected }: ModeProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const slot = useRef<HTMLSpanElement>(null);
  const options = useRef<(HTMLButtonElement | null)[]>([]);
  const lastWheel = useRef(0);
  const wheelId = useId();
  const clamp = (i: number) => Math.min(Math.max(i, 0), MODES.length - 1);
  const shut = () => {
    setOpen(false);
    slot.current?.querySelector<HTMLElement>(".chat-mode-chip")?.focus();
  };
  useOverlay(open, shut);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!slot.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);

  useEffect(() => {
    if (open) options.current[active]?.focus({ preventScroll: true });
  }, [open, active]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const to: Record<string, number> = { ArrowUp: active - 1, ArrowLeft: active - 1, ArrowDown: active + 1, ArrowRight: active + 1, Home: 0, End: MODES.length - 1 };
    if (e.key in to) {
      e.preventDefault();
      setActive(clamp(to[e.key]));
    } else if (e.key === "Tab") shut();
  };

  const onWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (Date.now() - lastWheel.current < 120) return;
    lastWheel.current = Date.now();
    setActive((a) => clamp(a + Math.sign(e.deltaY)));
  };

  const commit = (i: number) => {
    shut();
    void chooseMode(slug, MODES[i].id, mode, connected);
  };

  return (
    <span ref={slot} className="composer-picker-slot" data-picker="mode">
      <Button
        size="sm"
        className="chat-mode-chip"
        title="Permission mode"
        aria-expanded={open}
        aria-controls={open ? wheelId : undefined}
        onClick={() => {
          if (!open) setActive(Math.max(0, MODES.findIndex((m) => m.id === mode)));
          setOpen(!open);
        }}
      >
        <span className="sr-only">Mode:</span> {modeLabel(mode)}
        <ChevronsUpDown size={14} aria-hidden="true" />
      </Button>
      {open && (
        <div id={wheelId} className="chat-wheel">
          <div role="radiogroup" aria-label="Permission mode" className="chat-wheel-view" onKeyDown={onKeyDown} onWheel={onWheel}>
            <span className="chat-wheel-band" aria-hidden="true" />
            <div className="chat-wheel-track" style={{ "--i": active } as CSSProperties}>
              {MODES.map((m, i) => (
                <button
                  key={m.id}
                  ref={(el) => {
                    options.current[i] = el;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={i === active}
                  tabIndex={i === active ? 0 : -1}
                  className="chat-wheel-option"
                  data-dist={Math.min(2, Math.abs(i - active))}
                  onClick={() => commit(i)}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </span>
  );
}
