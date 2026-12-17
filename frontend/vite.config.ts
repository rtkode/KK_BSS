import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the API runs on :8000 and Vite proxies /api to it, so the browser sees one
// origin and the session cookie works without CORS. In production nginx does the same.
// The app version shown on the sign-in page. VERSION at the repo root holds the release
// (major.minor, raised by hand for a release); the build number is the count of commits, so it
// climbs by itself with every update. Builds without git (Docker) show the release alone.
function appVersion() {
  const read = (path: string) => { try { return readFileSync(new URL(path, import.meta.url), "utf8").trim(); } catch { return ""; } };
  const git = (args: string) => { try { return execSync(`git ${args}`, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return ""; } };
  const release = read("../VERSION") || JSON.parse(read("./package.json") || "{}").version || "0.0";
  const build = git("rev-list --count HEAD");
  return {
    version: build ? `${release}.${build}` : release,
    commit: git("rev-parse --short HEAD"),
    built: new Date().toISOString(),
  };
}
const APP = appVersion();

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(APP.version),
    __APP_COMMIT__: JSON.stringify(APP.commit),
    __APP_BUILT__: JSON.stringify(APP.built),
  },
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    port: 5173,
    // Leave CORS to the API: the shop pages run sandboxed (origin "null") and their Store API
    // preflights must reach the backend, not be answered by Vite for localhost only.
    cors: false,
    proxy: {
      "/api": { target: process.env.VITE_API_TARGET ?? "http://127.0.0.1:8000" },
      "/partner-api": { target: process.env.VITE_API_TARGET ?? "http://127.0.0.1:8000" },
      // Customer shops (/s/<partner>/) and their public Store API.
      "/s/": { target: process.env.VITE_API_TARGET ?? "http://127.0.0.1:8000" },
      "/store-api": { target: process.env.VITE_API_TARGET ?? "http://127.0.0.1:8000" },
    },
  },
});
