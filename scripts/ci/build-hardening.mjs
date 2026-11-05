import { build } from "esbuild";
import fs from "node:fs";
import { collectRuntimeEvidence } from "./runtime-evidence.mjs";
if (process.cwd() !== "/scratch/workspace" || process.platform !== "linux") throw Error("Use the isolated CI container");
const outdir = "/scratch/hardening-build";
fs.mkdirSync(outdir);
const banner = "import{createRequire}from'module';const require=createRequire(import.meta.url);import{fileURLToPath}from'url';import{dirname}from'path';const __filename=fileURLToPath(import.meta.url);const __dirname=dirname(__filename);";
for (const entry of ["api/boot.ts", "db/backup-workspace.ts", "api/workers/documentParserChild.ts"]) {
  await build({ entryPoints: [entry], outdir, bundle: true, platform: "node", target: "node24", format: "esm", banner: { js: banner },
    external: entry.endsWith("documentParserChild.ts") ? ["@napi-rs/canvas", "@napi-rs/canvas-*", "pdfjs-dist", "tesseract.js", "@tesseract.js-data/*"] : [] });
}
console.log(JSON.stringify({ type: "runtime-evidence", runtime: collectRuntimeEvidence() }));
console.log(`HARDENING_BUILD_PASSED node=${process.version}`);
