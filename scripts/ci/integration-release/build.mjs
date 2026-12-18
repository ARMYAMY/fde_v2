import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { build as buildClient } from "vite";
import { copyRuntimeDependencies } from "./dependencies.mjs";
import { exactSha, inventory, sha256, verifyRelease } from "./policy.mjs";
import { nodeBanner } from "./bundle-banner.mjs";

if (process.env.FDE_INTEGRATION_CI !== "1" || process.platform !== "linux" || process.cwd() !== "/scratch/workspace")
  throw Error("Build only in the isolated integration CI container");
const lock = JSON.parse(fs.readFileSync("scripts/ci/integration-release/runtime-lock.json", "utf8"));
if (process.versions.node !== lock.nodeVersion || process.arch !== "x64") throw Error("Unexpected build runtime/platform");
const commit = exactSha(process.env.FDE_RELEASE_COMMIT), sourceTree = exactSha(process.env.FDE_SOURCE_TREE);
const output = "/scratch/release";
fs.mkdirSync(output);
for (const name of ["app", "runtime", "tools", "bin", "meta"]) fs.mkdirSync(path.join(output, name));
fs.writeFileSync(path.join(output, "package.json"), JSON.stringify({ private: true, type: "module" }), { flag: "wx" });
fs.copyFileSync(process.execPath, path.join(output, "runtime/node"));
fs.copyFileSync("/opt/node/LICENSE", path.join(output, "meta/Node-LICENSE"));
fs.copyFileSync("/fde-os-packages.txt", path.join(output, "meta/os-prerequisites.txt"));
fs.copyFileSync("scripts/ci/integration-release/runtime-lock.json", path.join(output, "meta/runtime-lock.json"));
const packages = copyRuntimeDependencies(process.cwd(), output);
const options = { bundle: true, platform: "node", target: "node24", format: "esm", packages: "external", banner: { js: nodeBanner },
  alias: { "@db": path.resolve("db"), "@contracts": path.resolve("contracts"), "@": path.resolve("src") } };
await buildClient({ build: { outDir: path.join(output, "app/public"), emptyOutDir: false } });
if (fs.existsSync(path.join(output, "app/public/prototype.html"))) throw Error("Prototype must not be published");
await build({ ...options, entryPoints: ["api/boot.ts"], outfile: path.join(output, "app/boot.js") });
await build({ ...options, entryPoints: ["api/workers/documentParserChild.ts"], outfile: path.join(output, "app/document-parser-child.js") });
await build({ ...options, entryPoints: ["scripts/ci/integration-release/parser-probe.mjs"], outfile: path.join(output, "tools/parser-probe.mjs") });

// Package existing registered tools without executing legacy migrations or seed.
const { scripts } = JSON.parse(fs.readFileSync("package.json", "utf8"));
const tools = new Map();
for (const name of ["prebuild", "build", "postbuild"]) {
  for (const match of (scripts[name] ?? "").matchAll(/esbuild\s+(db\/[\w.-]+\.ts)\s[^&]*?--outfile=dist\/([\w.-]+)/g)) {
    if (tools.has(match[2]) && tools.get(match[2]) !== match[1]) throw Error("Conflicting registered migration tool");
    tools.set(match[2], match[1]);
  }
}
fs.mkdirSync(path.join(output, "tools/legacy"));
tools.set("migrate-risk-collaborators.js", "db/migrate-risk-collaborators.ts");
tools.set("migrate-project-risk-images.js", "db/migrate-project-risk-images.ts");
for (const [name, entry] of tools) await build({ ...options, entryPoints: [entry], outfile: path.join(output, "tools/legacy", name) });

// Consume B only from this exact source tree. Never borrow an unmerged branch.
const bootstrap = { available: fs.existsSync("db/bootstrap/manifest.json") };
if (bootstrap.available) {
  const to = path.join(output, "tools/bootstrap"); fs.mkdirSync(to);
  await build({ ...options, entryPoints: ["db/bootstrap/cli.ts"], outfile: path.join(to, "cli.mjs") });
  const manifestBytes = fs.readFileSync("db/bootstrap/manifest.json");
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  if (manifest.formatVersion !== 1 || !Array.isArray(manifest.steps) || !manifest.steps.length || manifest.steps.length > 32)
    throw Error("Invalid bootstrap steps");
  const copied = new Set();
  for (const step of manifest.steps) {
    if (typeof step?.file !== "string" || !/^[a-z0-9][a-z0-9_.-]*\.sql$/.test(step.file) ||
        typeof step.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(step.sha256) || copied.has(step.file))
      throw Error("Invalid bootstrap file registration");
    const source = path.join("db/bootstrap", step.file), stat = fs.lstatSync(source);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 256_000)
      throw Error("Unsafe bootstrap file");
    const bytes = fs.readFileSync(source);
    if (sha256(bytes) !== step.sha256) throw Error("Bootstrap SQL checksum mismatch");
    fs.writeFileSync(path.join(to, step.file), bytes, { flag: "wx" });
    copied.add(step.file);
  }
  fs.writeFileSync(path.join(to, "manifest.json"), manifestBytes, { flag: "wx" });
  bootstrap.manifestSha256 = sha256(manifestBytes);
}
for (const name of ["verify.mjs", "policy.mjs"]) fs.copyFileSync(path.join("scripts/ci/integration-release", name), path.join(output, "tools", name));
fs.copyFileSync("scripts/ci/integration-release/launch.sh", path.join(output, "bin/fde"));

// Syntax-check every generated entry, including dormant legacy/B tools. A
// successful esbuild invocation alone cannot detect raw-banner name collisions.
function checkEntries(dir) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    if (item.isDirectory()) checkEntries(full);
    else if (item.isFile() && /\.(?:mjs|js)$/.test(item.name)) execFileSync(process.execPath, ["--check", full]);
  }
}
for (const dir of ["app", "tools"]) checkEntries(path.join(output, dir));

const binaries = [];
function findNative(dir) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    if (item.isDirectory()) findNative(full);
    else if (item.isFile() && full.endsWith(".node")) binaries.push(full);
  }
}
findNative(path.join(output, "node_modules/.fde"));
const libraries = new Set();
const nativeModules = binaries.map(binary => {
  const owner = packages.find(p => binary.startsWith(path.join(output, p.path) + path.sep));
  const result = execFileSync("ldd", [binary], { encoding: "utf8" });
  if (result.includes("not found")) throw Error(`Unresolved native library: ${owner?.name}`);
  for (const line of result.split("\n")) {
    const found = line.match(/(?:=>\s*)?(\/\S+)/); if (found) libraries.add(found[1]);
  }
  return { name: owner?.name, version: owner?.version, binary: path.relative(output, binary), platform: lock.platform,
    abi: owner?.name === "better-sqlite3" ? `node-${process.versions.modules}` : "N-API",
    runtimeNodeModuleVersion: process.versions.modules, runtimeNapiVersion: process.versions.napi };
});
const nodeLibraries = execFileSync("ldd", [path.join(output, "runtime/node")], { encoding: "utf8" });
if (nodeLibraries.includes("not found")) throw Error("Unresolved Node runtime library");
for (const line of nodeLibraries.split("\n")) { const found = line.match(/(?:=>\s*)?(\/\S+)/); if (found) libraries.add(found[1]); }
const systemLibraries = [...libraries].sort().map(filename => {
  const real = fs.realpathSync(filename);
  const owner = execFileSync("dpkg-query", ["--search", real], { encoding: "utf8" }).split("\n")[0].split(": ")[0];
  const version = execFileSync("dpkg-query", ["-W", "-f=${Version}", owner], { encoding: "utf8" }).trim();
  return { name: path.basename(filename), path: filename, package: owner, version, sha256: sha256(fs.readFileSync(filename)) };
});
function seal(dir) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    if (item.isDirectory()) { seal(full); fs.chmodSync(full, 0o555); }
    else if (item.isFile()) fs.chmodSync(full, full === path.join(output, "runtime/node") || full === path.join(output, "bin/fde") ? 0o555 : 0o444);
  }
}
seal(output);
const manifest = { format: "fde-integration-v1", channel: "integration", commit, sourceTree,
  runtimeNodeVersion: process.versions.node, platform: lock.platform, runtimeLock: lock,
  nodeArchiveSha256: lock.nodeArchiveSha256, lockfileSha256: sha256(fs.readFileSync("pnpm-lock.yaml")),
  build: { runId: process.env.FDE_RUN_ID, attempt: process.env.FDE_RUN_ATTEMPT, imageId: process.env.FDE_BUILD_IMAGE_ID },
  bootstrap, registeredLegacyTools: [...tools.keys()].sort(), nativeModules, systemLibraries, packages, files: inventory(output) };
fs.writeFileSync(path.join(output, "release-manifest.json"), JSON.stringify(manifest, null, 2), { flag: "wx", mode: 0o444 });
verifyRelease(output, { commit, sourceTree, runtimeNodeVersion: lock.nodeVersion });
const archive = `fde-integration-${commit}-${process.env.FDE_RUN_ID}-${process.env.FDE_RUN_ATTEMPT}.tar.gz`;
execFileSync("tar", ["-czf", path.join("/release-output", archive), "-C", output, "."]);
const checksum = { archive, archiveSha256: sha256(fs.readFileSync(path.join("/release-output", archive))),
  manifestSha256: sha256(fs.readFileSync(path.join(output, "release-manifest.json"))), commit, sourceTree, channel: "integration" };
fs.writeFileSync("/release-output/release-checksums.json", JSON.stringify(checksum, null, 2), { flag: "wx" });
console.log(`FDE_INTEGRATION_BUILT ${JSON.stringify({ ...checksum, bootstrap: bootstrap.available, packages: packages.length, nativeModules: nativeModules.length })}`);
