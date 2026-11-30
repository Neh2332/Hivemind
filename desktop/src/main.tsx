import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/fonts.css";
import "@xterm/xterm/css/xterm.css";
import "./styles/tokens.css";
import "./styles/hive-tokens.css";
import "./styles/midnight.css";
import "./styles/legacy-aliases.css";
import "./styles/base.css";
import "./styles/a11y.css";
import { App } from "./App";
import { applyDesign } from "./lib/themes/catalog";

const persisted = (() => {
  try {
    return JSON.parse(localStorage.getItem("hivemind.app") ?? "{}");
  } catch {
    return undefined;
  }
})();
applyDesign(persisted?.state?.contrast === true);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
