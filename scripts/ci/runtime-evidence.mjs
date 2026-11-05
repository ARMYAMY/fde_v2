import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const workspaceRequire = createRequire(new URL("../../package.json", import.meta.url));
const packageNames = [
  "better-sqlite3",
  "pdfjs-dist",
  "@napi-rs/canvas",
  "tesseract.js",
  "@tesseract.js-data/eng",
  "@tesseract.js-data/chi_sim",
];

function readPackage(filename, name) {
  const data = JSON.parse(fs.readFileSync(filename, "utf8"));
  if (data.name !== name || typeof data.version !== "string"
      || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(data.version)) {
    throw Error("Invalid installed package metadata");
  }
  return { root: fs.realpathSync(path.dirname(filename)), version: data.version };
}

/** Resolve installed metadata without importing the package entry point.
 * Some packages intentionally hide package.json behind their exports map.
 */
function installedPackage(name) {
  try {
    return readPackage(workspaceRequire.resolve(`${name}/package.json`), name);
  } catch { /* Try the resolved public entry, then ordinary Node search roots. */ }
  try {
    let directory = path.dirname(workspaceRequire.resolve(name));
    while (true) {
      const metadata = path.join(directory, "package.json");
      if (fs.existsSync(metadata)) {
        try { return readPackage(metadata, name); } catch { /* Parent package may own the entry. */ }
      }
      const parent = path.dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  } catch { /* Data-only packages can omit a public entry point. */ }
  for (const directory of workspaceRequire.resolve.paths(name) ?? []) {
    try { return readPackage(path.join(directory, ...name.split("/"), "package.json"), name); }
    catch { /* Continue through the same resolution roots as Node. */ }
  }
  // Never include filesystem exceptions, absolute paths or ambient environment.
  throw Error(`Runtime evidence unavailable: ${name}`);
}

/** Called only by the existing isolated build workflow; does not install tools. */
export function collectRuntimeEvidence() {
  const installed = Object.fromEntries(packageNames.map(name => [name, installedPackage(name)]));
  let binarySha256;
  try {
    const root = installed["better-sqlite3"].root;
    const sqliteRequire = createRequire(path.join(root, "package.json"));
    // Match better-sqlite3's bindings resolver, but resolve the filename only:
    // do not load the native addon or create a database for evidence collection.
    const filename = sqliteRequire("bindings")({
      bindings: "better_sqlite3.node", module_root: root, path: true,
    });
    const realFilename = fs.realpathSync(filename);
    const relative = path.relative(root, realFilename);
    if (relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)
        || path.basename(realFilename) !== "better_sqlite3.node"
        || !fs.statSync(realFilename).isFile()) throw Error("Unexpected native addon");
    binarySha256 = createHash("sha256").update(fs.readFileSync(realFilename)).digest("hex");
  } catch {
    throw Error("Runtime evidence unavailable: better-sqlite3 native addon");
  }
  return {
    node: process.version,
    abi: process.versions.modules,
    platform: process.platform,
    arch: process.arch,
    packages: Object.fromEntries(packageNames.map(name => [name, installed[name].version])),
    native: { "better_sqlite3.node": { sha256: binarySha256 } },
  };
}
