import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const api = process.env.DATANEXUS_API_URL ?? "http://127.0.0.1:8102";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,
    strictPort: true,
    proxy: {
      "/api": { target: api, changeOrigin: false },
      "/healthz": { target: api },
      "/readyz": { target: api },
    },
  },
  preview: {
    port: 5174,
    strictPort: true,
    proxy: { "/api": { target: api }, "/healthz": { target: api }, "/readyz": { target: api } },
  },
  build: {
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ["react", "react-dom", "react-router-dom", "@tanstack/react-query"],
          flow: ["@xyflow/react"],
        },
      },
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
