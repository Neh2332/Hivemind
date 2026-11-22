import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/fonts.css";
import "@xterm/xterm/css/xterm.css";
import "./styles/tokens.css";
import "./styles/hive-tokens.css";
import "./styles/base.css";
import { App } from "./App";
import { applyCachedTheme, prePaintTheme } from "./lib/themes/catalog";

const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem("hivemind.app") ?? "{}")?.state;
  } catch {
    return undefined;
  }
})();
const prePaint = prePaintTheme(saved, window.matchMedia("(prefers-color-scheme: dark)").matches);
if (prePaint) document.documentElement.dataset.theme = prePaint;
applyCachedTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
