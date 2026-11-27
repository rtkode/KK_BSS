import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/plus-jakarta-sans";
import "./index.css";
import { applyTheme, loadStore, store } from "@kit/store";
import App from "./App";

loadStore()
  .catch(() => undefined)
  .finally(() => {
    applyTheme(
      { "--brand": "color_brand", "--brand-2": "color_brand_2", "--hot": "color_hot", "--night": "color_dark" },
      `${store.name} · Travel eSIM plans`,
    );
    createRoot(document.getElementById("root")!).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  });
