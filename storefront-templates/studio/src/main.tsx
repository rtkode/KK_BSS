import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource-variable/inter";
import "@fontsource-variable/outfit";
import "@fontsource-variable/space-grotesk";
import "@fontsource-variable/fraunces";
import "./index.css";
import { loadStore, store } from "@kit/store";
import App from "./App";

loadStore()
  .catch(() => undefined)
  .finally(() => {
    document.documentElement.lang = store.language || "en";
    if (store.favicon_url) {
      const link = document.querySelector<HTMLLinkElement>("link[rel='icon']");
      if (link) link.href = new URL(store.favicon_url, window.location.href).toString();
    }
    createRoot(document.getElementById("root")!).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  });
