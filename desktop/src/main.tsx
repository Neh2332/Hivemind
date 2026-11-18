import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@xterm/xterm/css/xterm.css";
import "./styles/tokens.css";
import "./styles/base.css";
import { App } from "./App";
import { applyCachedTheme } from "./lib/themes/catalog";

const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem("hivemind.app") ?? "{}")?.state?.theme;
  } catch {
    return undefined;
  }
})();
if (saved === "light" || (saved === "system" && !window.matchMedia("(prefers-color-scheme: dark)").matches)) {
  document.documentElement.dataset.theme = "light";
}
applyCachedTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
