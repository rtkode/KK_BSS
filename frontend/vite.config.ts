import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the API runs on :8000 and Vite proxies /api to it, so the browser sees one
// origin and the session cookie works without CORS. In production nginx does the same.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    port: 5173,
    proxy: {
      "/api": { target: process.env.VITE_API_TARGET ?? "http://127.0.0.1:8000" },
      "/partner-api": { target: process.env.VITE_API_TARGET ?? "http://127.0.0.1:8000" },
      // Customer shops (/s/<partner>/) and their public Store API.
      "/s/": { target: process.env.VITE_API_TARGET ?? "http://127.0.0.1:8000" },
      "/store-api": { target: process.env.VITE_API_TARGET ?? "http://127.0.0.1:8000" },
    },
  },
});
