import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/fonts.css";
import "@xterm/xterm/css/xterm.css";
import "./styles/tokens.css";
import "./styles/hive-tokens.css";
import "./styles/midnight.css";
import "./styles/base.css";
import "./styles/a11y.css";
import { App } from "./App";
import { applyCachedTheme, prePaintTheme } from "./lib/themes/catalog";

const persisted = (() => {
  try {
    return JSON.parse(localStorage.getItem("hivemind.app") ?? "{}");
  } catch {
    return undefined;
  }
})();
const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
const prePaint = prePaintTheme(persisted?.state, dark, typeof persisted?.version === "number" ? persisted.version : 0);
if (prePaint) document.documentElement.dataset.theme = prePaint;
applyCachedTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
