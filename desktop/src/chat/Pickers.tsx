import { Menu } from "@/components/Menu";
import { confirm } from "@/lib/dialogs";
import { errorText, toast } from "@/lib/toast";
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
        side="up"
        align="left"
        className="btn ghost sm"
        title="Model"
        trigger={
          <>
            <span className="sr-only">Model:</span>{" "}
            {modelLabel(model)}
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
  return (
    <span className="composer-picker-slot" data-picker="mode">
      <Menu
        side="up"
        align="left"
        className="btn ghost sm"
        title="Permission mode"
        trigger={
          <>
            <span className="sr-only">Mode:</span>{" "}
            {modeLabel(mode)}
          </>
        }
        items={MODES.map((m) => ({ label: m.label, hint: m.hint, checked: m.id === mode, onClick: () => void chooseMode(slug, m.id, mode, connected) }))}
      />
    </span>
  );
}
