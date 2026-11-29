import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Built with relative paths ("./"), so the same files work on a shop's own domain and under
// /s/<partner>/ on the platform's address. Pages use #/ links, so no server rules are needed.
export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  // @kit: the shared customer form (../_kit/customer.tsx), also used by the other templates.
  resolve: { alias: { "@": path.resolve(__dirname, "./src"), "@kit": path.resolve(__dirname, "../_kit") }, dedupe: ["react", "react-dom"] },
  build: { outDir: "dist", emptyOutDir: true, assetsDir: "build" },
  server: {
    port: 5174,
    // `npm run dev` with a running API shows a real shop: open /?store=<partner short name>.
    proxy: { "/store-api": { target: process.env.VITE_API_TARGET ?? "http://127.0.0.1:8000" } },
  },
});
