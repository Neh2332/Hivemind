import { installFakeApi } from "./fakeApi";

const VIEWS = ["chat", "home", "team", "board", "build", "review", "plans", "activity", "channels", "notes", "git", "github", "files", "memory", "security", "settings", "gelato", "gelato-area", "gelato-drafts", "gelato-skills"];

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
  installFakeApi({ screen: q.get("screen") ?? "prompt", approvals: q.get("approvals") === "on", gelato: q.get("gelato") });
  try {
    localStorage.removeItem("hivemind.app");
  } catch {}
  const root = document.documentElement;
  root.dataset.preview = "1";
  if (q.get("glass") === "off") root.dataset.glass = "off";
  if (q.get("motion") === "reduce") root.dataset.motion = "reduce";

  const { useApp } = await import("@/store");
  const theme = q.get("theme");
  const view = q.get("view") ?? "home";
  const ws = q.get("ws");
  useApp.setState({
    slug: ws || null,
    view: (VIEWS.includes(view) ? view : "home") as never,
    ...(theme === "light" || theme === "dark" ? { theme, themeId: "hivemind" } : theme ? { themeId: theme } : {}),
  });

  const [{ createRoot }, { StrictMode }, { App }] = await Promise.all([import("react-dom/client"), import("react"), import("@/App")]);
  await import("@/styles/fonts.css");
  await import("@xterm/xterm/css/xterm.css");
  await import("@/styles/tokens.css");
  await import("@/styles/hive-tokens.css");
  await import("@/styles/midnight.css");
  await import("@/styles/base.css");
  await import("@/styles/a11y.css");
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void main();
