import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The dev server proxies /api to the Rust bridge (`cargo run --bin finder-devserver`),
// so the same React bundle runs in a browser or inside the Tauri window.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 5183,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:5184",
        changeOrigin: false,
      },
    },
  },
  build: {
    target: "safari15",
    outDir: "dist",
    sourcemap: false,
  },
});
