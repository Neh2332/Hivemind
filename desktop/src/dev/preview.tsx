import { installFakeApi } from "./fakeApi";

const VIEWS = ["chat", "home", "team", "board", "build", "review", "plans", "activity", "channels", "notes", "git", "github", "files", "memory", "security", "settings", "gelato", "gelato-area", "gelato-drafts", "gelato-skills", "inbox", "run", "history", "context", "usage", "environment", "notifications"];

const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function main() {
  const q = new URLSearchParams(window.location.search);
  if (q.get("axe") === "1") {
    Object.assign(window, {
      __runAxe: async () => {
        const axe = (await import("axe-core")).default;
        return axe.run(document, { runOnly: { type: "tag", values: AXE_TAGS } });
      },
    });
  }
  installFakeApi({ screen: q.get("screen") ?? "prompt", approvals: q.get("approvals") === "on", gelato: q.get("gelato"), scene: q.get("scene") });
  try {
    localStorage.removeItem("hivemind.app");
  } catch {}
  const root = document.documentElement;
  root.dataset.preview = "1";
  root.dataset.design = "midnight";
  if (q.get("motion") === "reduce") root.dataset.motion = "reduce";

  const { useApp } = await import("@/store");
  const view = q.get("view") ?? "home";
  const ws = q.get("ws");
  useApp.setState({
    slug: ws || null,
    view: (VIEWS.includes(view) ? view : "home") as never,
  });

  if (q.get("panel") === "closed") useApp.setState({ sessionPanel: false });
  if (q.get("palette") === "1") useApp.setState({ palette: "commands" });

  const [{ createRoot }, { StrictMode }, { App }] = await Promise.all([import("react-dom/client"), import("react"), import("@/App")]);
  await import("@/styles/fonts.css");
  await import("@xterm/xterm/css/xterm.css");
  await import("@/styles/midnight.css");
  await import("@/styles/base.css");
  await import("@/styles/a11y.css");
  const Page = view === "ui-gallery" ? (await import("./Gallery")).Gallery : App;
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <Page />
    </StrictMode>,
  );
}

void main();
