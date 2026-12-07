import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const fields = ["nodeVersion", "modulesAbi", "platform", "arch", "packageSha256", "lockSha256", "binarySha256"];
export function verifyManifest(actual, recorded) {
  for (const name of fields) {
    if (typeof actual[name] !== "string" || actual[name] !== recorded[name])
      throw new Error(`Native dependency cache mismatch: ${name}`);
  }
}

function inspect(root) {
  const require = createRequire(path.join(root, "package.json"));
  const binary = fs.realpathSync(require.resolve("better-sqlite3/build/Release/better_sqlite3.node"));
  if (!binary.startsWith(path.join(root, "node_modules") + path.sep) || !fs.lstatSync(binary).isFile())
    throw new Error("Native binary escaped dependency directory");
  const digest = name => createHash("sha256").update(fs.readFileSync(name)).digest("hex");
  return {
    nodeVersion: process.version, modulesAbi: process.versions.modules,
    platform: process.platform, arch: process.arch,
    packageSha256: digest(path.join(root, "package.json")),
    lockSha256: digest(path.join(root, "pnpm-lock.yaml")), binarySha256: digest(binary),
  };
}

function probe(root) {
  const require = createRequire(path.join(root, "package.json"));
  const Database = require("better-sqlite3");
  const db = new Database(":memory:");
  try {
    if (db.prepare("select 42 as answer").get().answer !== 42) throw new Error("Native SQLite probe failed");
  } finally { db.close(); }
}

function buildOnce(root) {
  const require = createRequire(path.join(root, "package.json"));
  const packageRoot = path.dirname(fs.realpathSync(require.resolve("better-sqlite3/package.json")));
  const prefix = path.resolve(path.dirname(process.execPath), "..");
  const nodeGyp = path.join(prefix, "lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js");
  if (!packageRoot.startsWith(path.join(root, "node_modules") + path.sep) || !fs.statSync(nodeGyp).isFile())
    throw new Error("Unexpected native build tool or package path");
  // npm rebuild can visit the same pnpm package through multiple symlinks and
  // race node-gyp in one build directory. Invoke the pinned bundled tool once.
  const result = spawnSync(process.execPath, [nodeGyp, "rebuild", "--release", `--nodedir=${prefix}`],
    { cwd: packageRoot, env: process.env, stdio: "inherit", timeout: 240_000 });
  if (result.error || result.status !== 0) throw result.error ?? new Error(`Native build failed: ${result.status ?? result.signal}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, filename] = process.argv.slice(2);
  if (!["build", "write", "verify"].includes(mode) || !filename || process.platform !== "linux")
    throw new Error("Use build/write/verify inside the isolated Linux dependency environment");
  const root = process.cwd();
  if (mode === "build") buildOnce(root);
  const actual = inspect(root);
  if (mode === "verify") verifyManifest(actual, JSON.parse(fs.readFileSync(filename, "utf8")));
  probe(root);
  if (mode !== "verify") fs.writeFileSync(filename, JSON.stringify(actual), { flag: "wx" });
  console.log(`FDE_NATIVE_CACHE ${JSON.stringify({mode, ...actual})}`);
}
