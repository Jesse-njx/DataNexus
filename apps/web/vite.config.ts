import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const api = process.env.DATANEXUS_API_URL ?? "http://127.0.0.1:8102";
// VITE_BASE_PATH=/~user/app/ builds for a path prefix (see src/lib/basePath.ts). `vite preview` then serves the
// build under that prefix, so its proxy accepts the API under the prefix as well.
const BASE = process.env.VITE_BASE_PATH || "/";
const PREFIX = BASE.replace(/\/$/, "");
const previewProxy = Object.fromEntries(
  ["/api", "/healthz", "/readyz"].flatMap((p) => [
    [p, { target: api }],
    ...(PREFIX ? [[PREFIX + p, { target: api, rewrite: (path: string) => path.slice(PREFIX.length) }]] : []),
  ]),
);

export default defineConfig({
  base: BASE,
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
    // Any Host is accepted: the public hostname is not known at build time, and the API checks Origin itself.
    allowedHosts: true,
    proxy: previewProxy,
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
