import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Relative paths ("./") and #/ links: the same files work on a shop's own domain, its
// sub-domain and under /s/<shop>/ on the platform's address.
export default defineConfig({
  base: "./",
  plugins: [react()],
  resolve: { alias: { "@kit": path.resolve(__dirname, "../_kit") }, dedupe: ["react", "react-dom"] },
  build: { outDir: "dist", emptyOutDir: true, assetsDir: "build" },
  server: {
    port: 5178,
    fs: { allow: [".."] },
    // With a running API, /?store=<shop> shows a real shop.
    proxy: { "/store-api": { target: process.env.VITE_API_TARGET ?? "http://127.0.0.1:8000" } },
  },
});
