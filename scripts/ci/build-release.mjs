import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { build as buildClient } from "vite";
import { build as buildServer } from "esbuild";
import { collectRuntimeEvidence } from "./runtime-evidence.mjs";

// Run only in the hosted offline container; never install or build on production.
const commit = process.env.FDE_RELEASE_COMMIT;
const sourceTree = process.env.FDE_SOURCE_TREE;
if (!/^[a-f0-9]{40}$/.test(commit ?? "") || !/^[a-f0-9]{40}$/.test(sourceTree ?? "")) {
  throw new Error("An exact source commit and tree are required");
}
const output = "/scratch/release";
fs.mkdirSync(output);
await buildClient({ build: { outDir: path.join(output, "public"), emptyOutDir: false } });
const { scripts } = JSON.parse(fs.readFileSync("package.json", "utf8"));
const targets = new Map();
targets.set("backup-workspace.js", "db/backup-workspace.ts");
for (const name of ["prebuild", "build", "postbuild", "build:document-parser"]) {
  for (const match of scripts[name].matchAll(/esbuild\s+([\w/.-]+).*?--outfile=dist\/([\w.-]+)/g)) {
    targets.set(match[2], match[1]);
  }
}
const banner = "import{createRequire}from'module';const require=createRequire(import.meta.url);import{fileURLToPath}from'url';import{dirname}from'path';const __filename=fileURLToPath(import.meta.url);const __dirname=dirname(__filename);";
for (const [filename, entry] of targets) {
  await buildServer({
    entryPoints: [entry], bundle: true, platform: "node", target: "node24", format: "esm",
    outfile: path.join(output, filename), banner: { js: banner },
    external: entry.endsWith("documentParserChild.ts")
      ? ["@napi-rs/canvas", "@napi-rs/canvas-*", "pdfjs-dist", "tesseract.js", "@tesseract.js-data/*"] : [],
  });
}
if (fs.existsSync(path.join(output, "public/prototype.html"))) throw new Error("Prototype must not be published");
const sha = data => createHash("sha256").update(data).digest("hex");
const files = {};
function record(directory) {
  for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    const filename = path.join(directory, item.name);
    if (item.isDirectory()) record(filename);
    else if (item.isFile()) files[path.relative(output, filename)] = sha(fs.readFileSync(filename));
    else throw new Error("Release cannot contain links or special files");
  }
}
record(output);
const manifest = {
  commit, sourceTree, builtAt: new Date().toISOString(), node: process.version,
  targetNode: "24", lockfileSha256: sha(fs.readFileSync("pnpm-lock.yaml")), files,
  runtime: collectRuntimeEvidence(),
  runtimeDependencies: "Prepare an isolated Node 24 runtime from this lockfile; do not reuse Node 20 native modules",
};
fs.writeFileSync(path.join(output, "release-manifest.json"), JSON.stringify(manifest, null, 2), { flag: "wx" });
const name = `workspace-${commit.slice(0, 7)}-test-foundation.tar.gz`;
execFileSync("tar", ["-czf", path.join("/release-output", name), "-C", output, "."]);
const archiveSha256 = sha(fs.readFileSync(path.join("/release-output", name)));
fs.writeFileSync(path.join("/release-output", "release-checksums.json"), JSON.stringify({ archive: name, archiveSha256, ...manifest }, null, 2), { flag: "wx" });
// A separate guarded diagnostic, not part of the deployed application archive.
// It can replay the existing SIGKILL tests against an isolated restored copy.
await buildServer({
  entryPoints: ["tests/support/concurrentActor.ts"], bundle: true, platform: "node",
  target: "node24", format: "esm", outfile: "/release-output/concurrent-actor.mjs",
  banner: { js: banner }, external: ["better-sqlite3"],
});
console.log(JSON.stringify({ commit, archive: name, archiveSha256, entries: targets.size }));
