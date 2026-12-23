import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
export default defineConfig({
  plugins: [react()],
  resolve: {
    extensions: [".ts", ".tsx", ".mts", ".mjs", ".js", ".jsx", ".json"],
    alias: { events: resolve("node_modules/events/events.js") },
  },
  build: { outDir: resolve("radio/build/matrix"), emptyOutDir: true },
  define: { "process.env.HAILFREQ_TEST": '"0"' },
});
