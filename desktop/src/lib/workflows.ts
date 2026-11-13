import { emit } from "./bus";
import { prompt } from "./dialogs";

export const BUILD_NEXT =
  'Build the next task: run bd ready --json, take the top issue and claim it with bd update <id> --claim. Make the smallest complete change that does it, with a test. Run the project\'s checks. If they pass, close the issue with bd close <id> -r "<one line on what changed>". Report what you changed. If nothing is ready, say so and stop.';

export const SENIOR_REVIEW =
  "Senior PR review: use the ponytail-review skill on this branch's changes against the base branch, including uncommitted changes. Fix every finding that is a real problem, re-run the project's checks, and list what you fixed and what you left and why.";

export const SHIP_PR =
  "Ship this branch: run the project's tests and stop if any fail. If they pass, commit the work as one Conventional Commits commit (no Co-Authored-By or generated-by lines), push the branch, then open a pull request with gh pr create, or update the existing one with gh pr edit, with a description of what changed, why and how to test it. Print the PR URL.";

export const BMAD_MISSING_HINT = "BMAD skills are not installed; Claude plays the roles itself";

export const buildNext = () => BUILD_NEXT;
export const seniorReview = () => SENIOR_REVIEW;
export const shipPr = () => SHIP_PR;

export const buildOne = (id: string, title: string) =>
  `Build Beads issue ${id} (${title}): claim it with bd update ${id} --claim. Make the smallest complete change that does it, with a test. Run the project's checks. If they pass, close it with bd close ${id} -r "<one line on what changed>". Report what you changed.`;

export function featureSlug(feature: string): string {
  const slug = feature
    .trim()
    .split(/\s+/)
    .slice(0, 6)
    .join(" ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  return slug || "feature";
}

export function planFeature(feature: string): string {
  const slug = featureSlug(feature);
  return `Plan this feature with the BMAD method: ${feature}

Work through the phases in order and keep each one short: analyst brief, PM PRD, architecture, then epics and stories. Use the BMAD skills if they are installed (bmad-agent-analyst, bmad-prd, bmad-architecture, bmad-create-epics-and-stories); otherwise play each role yourself. Write the PRD to docs/specs/${slug}/prd.md and the architecture to docs/specs/${slug}/architecture.md. Then create one Beads issue per story with bd create (type story, under one epic issue for the feature, with blocked-by dependencies where a story needs another first) and print the list of issue ids.`;
}

export function sendPrompt(text: string): void {
  emit("terminal:send", { text, submit: true });
}

export async function askPlanFeature(bmadReady: boolean): Promise<void> {
  const feature = await prompt({
    title: "Plan feature (BMAD)",
    body: bmadReady ? "Claude runs the BMAD phases and turns the stories into Beads issues." : `${BMAD_MISSING_HINT}.`,
    confirmLabel: "Send to Claude",
    input: { label: "Describe the feature in one paragraph", multiline: true, placeholder: "Let users reset their password from the login page" },
  });
  if (feature) sendPrompt(planFeature(feature));
}
