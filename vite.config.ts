import devServer from "@hono/vite-dev-server";
import path from "path";
import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { builtinCustomerData } from "./src/data/builtinCustomerData";
const __dirname = import.meta.dirname;
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { inspectAttr } from "kimi-plugin-inspect-react";

// https://vite.dev/config/
export default defineConfig(({ command }) => ({
  define: {
    __LANDING_CUSTOMERS__: JSON.stringify(Object.entries(builtinCustomerData).map(([id, data]) => ({
      id, name: data.customer_profile.name, industry: data.customer_profile.industry,
      summary: data.customer_summary.slice(0, 120) + "...",
    }))),
  },
  plugins: [
    {
      name: "gzip-static-assets",
      apply: "build",
      enforce: "post",
      writeBundle({ dir }, bundle) {
        if (!dir) return;
        for (const name of Object.keys(bundle)) {
          if (!/^assets\/.+\.(js|css)$/.test(name)) continue;
          // Vite patches dynamic-import URLs at the end of generation.
          const filename = path.resolve(dir, name);
          writeFileSync(filename + ".gz", gzipSync(readFileSync(filename)));
        }
      },
    },
    devServer({ entry: "api/boot.ts", exclude: [/^\/(?!api\/).*$/] }),
    command === "serve" ? inspectAttr() : null,
    react(),
  ],
  server: {
    port: 3000,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@contracts": path.resolve(__dirname, "./contracts"),
      "@db": path.resolve(__dirname, "./db"),
      db: path.resolve(__dirname, "./db"),
    },
  },
  envDir: path.resolve(__dirname),
  build: {
    outDir: path.resolve(__dirname, "dist/public"),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks: undefined,
      },
    },
  },
}));
