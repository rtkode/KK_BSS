import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "./index.css";
import { applyTheme, loadStore, store } from "@kit/store";
import App from "./App";

loadStore()
  .catch(() => undefined)
  .finally(() => {
    applyTheme(
      { "--accent": "color_accent", "--ink": "color_text", "--bg": "color_background", "--surface": "color_surface" },
      `${store.name} · eSIM for every trip`,
    );
    createRoot(document.getElementById("root")!).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  });
