import path from "node:path";
import { build } from "esbuild";
import { build as buildPrototype } from "vite";
if(process.cwd()!=="/scratch/workspace")throw Error("Use hosted scratch workspace");
await buildPrototype({ mode:"test", base:"/prototype-preview/", build:{outDir:"/scratch/prototype-public",emptyOutDir:false,rollupOptions:{input:"prototype.html"}} });
await build({entryPoints:["tests/support/e2eServer.ts"],outfile:".local/e2e-tools/server.mjs",bundle:true,packages:"external",platform:"node",format:"esm",target:"node24",alias:{"@db":path.resolve("db"),"@contracts":path.resolve("contracts")},banner:{js:"import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"}});
