import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { build as buildClient } from "vite";
import { build as buildServer } from "esbuild";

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
for (const name of ["prebuild", "build", "postbuild", "build:document-parser"]) {
  for (const command of scripts[name].split(" && ")) {
    const target = /^esbuild\s+([\w/.-]+).*?--outfile=dist\/([\w.-]+)/.exec(command);
    if (target) {
      const [, entry, filename] = target;
      const external = Array.from(command.matchAll(/--external:([^\s"]+)/g), match => match[1]);
      targets.set(filename, { entry, external });
    }
  }
}
const banner = "import{createRequire}from'module';const require=createRequire(import.meta.url);import{fileURLToPath}from'url';import{dirname}from'path';const __filename=fileURLToPath(import.meta.url);const __dirname=dirname(__filename);";
for (const [filename, { entry, external }] of targets) {
  console.log(`Bundling ${filename}`);
  await buildServer({
    entryPoints: [entry], bundle: true, platform: "node", target: "node20", format: "esm",
    outfile: path.join(output, filename), banner: { js: banner },
    external,
  });
}
if (fs.existsSync(path.join(output, "public/prototype.html"))) throw new Error("Prototype must not be published");
// Only ship the reviewed gateway files, never a local CA, key or environment file.
const gatewayDir = path.join(output, "https");
fs.mkdirSync(gatewayDir);
for (const name of ["Caddyfile", "tls-internal.caddy", "tls-provided.caddy", "check.py", "hotel-ports.py", "README.md"]) {
  fs.copyFileSync(path.join("deploy/https", name), path.join(gatewayDir, name));
}
const unitDir = path.join(gatewayDir, "systemd");
fs.mkdirSync(unitDir);
for (const name of ["fde-https-backend.service","fde-https-gateway.service","fde-https-backend-health.timer","fde-https-backend-health.service","backend-health.py"]) {
  fs.copyFileSync(path.join("deploy/https/systemd", name), path.join(unitDir, name));
}
// The installed pre-HTTPS version cannot bind to loopback. Keep a recovery entry
// for this first cut, built from the pinned old sources with only the bind address changed.
const previous = "/rollback-src";
const boot = fs.readFileSync(path.join(previous, "api/boot.ts"), "utf8");
const listen = "serve({ fetch: app.fetch, port },";
if (boot.split(listen).length !== 2) throw new Error("Unexpected rollback bootstrap");
console.log("Bundling the pinned recovery backend");
await buildServer({
  stdin: { contents: boot.replace(listen, 'serve({ fetch: app.fetch, port, hostname: "127.0.0.1" },'),
    resolveDir: path.join(previous, "api"), loader: "ts" },
  alias: { "@db": path.join(previous, "db"), "@contracts": path.join(previous, "contracts"),
    "@": path.join(previous, "src") },
  nodePaths: [path.resolve("node_modules")], bundle: true, platform: "node", target: "node20",
  external: ["@napi-rs/canvas", "@napi-rs/canvas-*"],
  format: "esm", banner: { js: banner }, outfile: path.join(gatewayDir, "recovery-8621c85/boot.js"),
});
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
  targetNode: "20", lockfileSha256: sha(fs.readFileSync("pnpm-lock.yaml")), files,
  runtimeDependencies: "Reuse existing server runtime; no credential or node_modules is packaged",
};
fs.writeFileSync(path.join(output, "release-manifest.json"), JSON.stringify(manifest, null, 2), { flag: "wx" });
const name = `workspace-${commit.slice(0, 7)}-test-foundation.tar.gz`;
execFileSync("tar", ["-czf", path.join("/release-output", name), "-C", output, "."]);
const archiveSha256 = sha(fs.readFileSync(path.join("/release-output", name)));
fs.writeFileSync(path.join("/release-output", "release-checksums.json"), JSON.stringify({ archive: name, archiveSha256, ...manifest }, null, 2), { flag: "wx" });
// A separate guarded diagnostic, not part of the deployed application archive.
// It can replay the existing SIGKILL tests against an isolated restored copy.
console.log("Bundling the isolated concurrency diagnostic");
await buildServer({
  entryPoints: ["tests/support/concurrentActor.ts"], bundle: true, platform: "node",
  target: "node20", format: "esm", outfile: "/release-output/concurrent-actor.mjs",
  banner: { js: banner }, external: ["better-sqlite3", ...targets.get("boot.js").external],
});
console.log(JSON.stringify({ commit, archive: name, archiveSha256, entries: targets.size }));
