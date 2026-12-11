import path from "node:path";
import fs from "node:fs";
import { build as buildClient } from "vite";
import { build } from "esbuild";
if(process.cwd()!=="/scratch/workspace")throw Error("Use hosted scratch workspace");
// Give the project chunk a previous release hash while keeping the same real UI.
process.env.NODE_ENV = "production";
await buildClient({ mode: "production", build: { outDir: "/scratch/browser-previous", emptyOutDir: false },
  plugins: [{ name: "previous-project-revision", augmentChunkHash(chunk) {
    if (chunk.name === "ProjectList") return "previous-project-revision";
  } }],
});
fs.symlinkSync("/scratch/browser-public", "/scratch/browser-active");
await build({entryPoints:["tests/support/e2eServer.ts"],outfile:".local/e2e-tools/server.mjs",bundle:true,packages:"external",platform:"node",format:"esm",target:"node24",alias:{"@db":path.resolve("db"),"@contracts":path.resolve("contracts")},banner:{js:"import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"}});
await build({entryPoints:["tests/support/materialE2eServer.ts"],outfile:".local/e2e-tools/material-server.mjs",bundle:true,packages:"external",platform:"node",format:"esm",target:"node24",alias:{"@db":path.resolve("db"),"@contracts":path.resolve("contracts")},banner:{js:"import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"}});
