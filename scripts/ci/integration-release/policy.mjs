import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

export const sha256 = value => createHash("sha256").update(value).digest("hex");
export function exactSha(value) {
  if (!/^[a-f0-9]{40}$/.test(value ?? "")) throw Error("Exact 40-character source SHA required");
  return value;
}
export function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}
export function safeRelative(value) {
  if (typeof value !== "string" || !value || value.includes("\\") || value.includes("\0") || path.posix.isAbsolute(value) || value.split("/").some(p => !p || p === "." || p === ".."))
    throw Error("Unsafe manifest path");
  return value;
}

// Record directories and internal relative links as well as file bytes/modes.
// Reject external/cyclic/dangling links, devices, sockets and unknown top roots.
export function inventory(directory) {
  const root = fs.realpathSync(directory);
  if (fs.lstatSync(directory).isSymbolicLink()) throw Error("Release root cannot be a link");
  const entries = {};
  let count = 0;
  const roots = new Set(["app", "runtime", "node_modules", "tools", "bin", "meta", "package.json"]);
  function walk(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      if (dir === root && name === "release-manifest.json") continue;
      const full = path.join(dir, name), rel = path.relative(root, full).split(path.sep).join("/");
      safeRelative(rel);
      if (!roots.has(rel.split("/")[0])) throw Error(`Unexpected release root: ${rel}`);
      if (++count > 100_000) throw Error("Release entry limit exceeded");
      const st = fs.lstatSync(full), mode = st.mode & 0o777;
      if (st.isSymbolicLink()) {
        const target = fs.readlinkSync(full);
        if (path.isAbsolute(target) || !inside(root, path.resolve(dir, target)) || !inside(root, fs.realpathSync(full)))
          throw Error(`External release link: ${rel}`);
        entries[rel] = { type: "link", target };
      } else if (st.isDirectory()) {
        entries[rel] = { type: "directory", mode };
        walk(full);
      } else if (st.isFile() && st.nlink === 1) {
        if (st.size > 512 * 1024 * 1024) throw Error(`Oversized release member: ${rel}`);
        entries[rel] = { type: "file", mode, size: st.size, sha256: sha256(fs.readFileSync(full)) };
      } else throw Error(`Special or hard-linked release member: ${rel}`);
    }
  }
  walk(root);
  return entries;
}

export function verifyRelease(directory, expected = {}) {
  const root = fs.realpathSync(directory);
  const manifestPath = path.join(root, "release-manifest.json");
  const st = fs.lstatSync(manifestPath);
  if (!st.isFile() || st.nlink !== 1 || st.size > 32 * 1024 * 1024) throw Error("Unsafe release manifest");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (manifest.format !== "fde-integration-v1" || manifest.channel !== "integration") throw Error("Unknown release channel/format");
  exactSha(manifest.commit); exactSha(manifest.sourceTree);
  for (const key of ["commit", "sourceTree", "runtimeNodeVersion"])
    if (expected[key] && manifest[key] !== expected[key]) throw Error(`Unexpected ${key}`);
  for (const name of Object.keys(manifest.files ?? {})) safeRelative(name);
  const actual = inventory(root);
  const names = Object.keys(actual).sort(), recorded = Object.keys(manifest.files ?? {}).sort();
  if (JSON.stringify(names) !== JSON.stringify(recorded)) throw Error("Release file set mismatch");
  for (const name of names)
    if (JSON.stringify(actual[name]) !== JSON.stringify(manifest.files[name])) throw Error(`Release member mismatch: ${name}`);
  for (const name of ["runtime/node", "app/boot.js", "app/document-parser-child.js", "app/public/index.html", "bin/fde", "tools/parser-probe.mjs"])
    if (actual[name]?.type !== "file") throw Error(`Missing required release member: ${name}`);
  if (!Array.isArray(manifest.nativeModules) || !manifest.nativeModules.some(m => m.name === "better-sqlite3") || !manifest.nativeModules.some(m => m.name.startsWith("@napi-rs/canvas")))
    throw Error("Missing native module metadata");
  if (!Array.isArray(manifest.systemLibraries) || !manifest.systemLibraries.length) throw Error("Missing OS prerequisites");
  return manifest;
}
