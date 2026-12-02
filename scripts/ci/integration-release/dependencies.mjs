import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { inside } from "./policy.mjs";

export function copyRuntimeDependencies(source, output) {
  const sourceRoot = fs.realpathSync(path.join(source, "node_modules"));
  const destination = path.join(output, "node_modules");
  const store = path.join(destination, ".fde");
  fs.mkdirSync(store, { recursive: true });
  const copied = new Map();
  const packages = [];
  function locate(name, parent) {
    if (!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(name)) throw Error("Invalid dependency name");
    const req = createRequire(path.join(parent, "package.json"));
    // A declared npm dependency can share a builtin name (string_decoder,
    // events, buffer). Ask for ordinary package lookup paths, not builtin paths.
    for (const base of req.resolve.paths("__fde_runtime_lookup__") ?? []) {
      const candidate = path.join(base, name);
      if (fs.existsSync(path.join(candidate, "package.json"))) {
        const real = fs.realpathSync(candidate);
        if (!inside(sourceRoot, real)) throw Error(`Dependency outside prepared closure: ${name}`);
        return real;
      }
    }
    return null;
  }
  function link(base, name, to) {
    const entry = path.join(base, name);
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.symlinkSync(path.relative(path.dirname(entry), to), entry, "dir");
  }
  function copy(real) {
    if (copied.has(real)) return copied.get(real);
    const meta = JSON.parse(fs.readFileSync(path.join(real, "package.json"), "utf8"));
    // Path identity distinguishes peer-context variants of the same package.
    const id = createHash("sha256").update(path.relative(sourceRoot, real)).digest("hex").slice(0, 24);
    const dest = path.join(store, id);
    copied.set(real, dest);
    fs.cpSync(real, dest, { recursive: true, dereference: false, errorOnExist: true, force: false, verbatimSymlinks: true });
    packages.push({ name: meta.name, version: meta.version, path: path.relative(output, dest) });
    const deps = new Map(Object.keys(meta.dependencies ?? {}).map(n => [n, false]));
    for (const n of Object.keys(meta.optionalDependencies ?? {})) deps.set(n, true);
    // Peer imports also resolve from the package's own pnpm dependency context.
    for (const n of Object.keys(meta.peerDependencies ?? {}))
      if (!deps.has(n)) deps.set(n, Boolean(meta.peerDependenciesMeta?.[n]?.optional));
    for (const [name, optional] of deps) {
      const located = locate(name, real);
      if (!located) { if (optional) continue; throw Error(`Missing runtime dependency: ${meta.name} -> ${name}`); }
      link(path.join(dest, "node_modules"), name, copy(located));
    }
    return dest;
  }
  const project = JSON.parse(fs.readFileSync(path.join(source, "package.json"), "utf8"));
  for (const name of Object.keys(project.dependencies).sort()) {
    const located = locate(name, source);
    if (!located) throw Error(`Missing project runtime dependency: ${name}`);
    link(destination, name, copy(located));
  }
  return packages.sort((a, b) => a.path.localeCompare(b.path));
}
