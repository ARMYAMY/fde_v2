import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { exactSha, safeRelative, inventory, verifyRelease } from "./policy.mjs";
import { copyRuntimeDependencies } from "./dependencies.mjs";
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { nodeBanner } from "./bundle-banner.mjs";
if (process.env.FDE_INTEGRATION_CI !== "1" || process.platform !== "linux") throw Error("Isolated CI only");
const fixture = () => fs.mkdtempSync("/scratch/policy-");
test("raw banner preserves CLI named imports and catches the previous collision", async () => {
  const root = fixture();
  const source = "import {fileURLToPath} from 'node:url'; import {dirname} from 'node:path'; import {createRequire} from 'node:module'; console.log(dirname(fileURLToPath(import.meta.url)), typeof createRequire(import.meta.url));";
  const old = "import{createRequire}from'node:module';const require=createRequire(import.meta.url);import{fileURLToPath}from'node:url';import{dirname}from'node:path';const __filename=fileURLToPath(import.meta.url);const __dirname=dirname(__filename);";
  for (const [name, banner] of [["old", old], ["current", nodeBanner]]) {
    const file = path.join(root, name + ".mjs");
    await build({ stdin: { contents: source, resolveDir: root }, bundle: true, platform: "node", target: "node24", format: "esm", banner: { js: banner }, outfile: file });
    const parsed = spawnSync(process.execPath, ["--check", file], { encoding: "utf8", timeout: 10_000 });
    if (name === "old") { assert.notEqual(parsed.status, 0); assert.match(parsed.stderr, /already been declared/); }
    else {
      assert.equal(parsed.status, 0, parsed.stderr);
      const run = spawnSync(process.execPath, [file], { encoding: "utf8", timeout: 10_000 });
      assert.equal(run.status, 0, run.stderr); assert.ok(run.stdout.includes(root + " function"));
    }
  }
});
test("fixed source IDs and member paths reject ambiguous input", () => {
  assert.equal(exactSha("a".repeat(40)), "a".repeat(40));
  for (const value of ["main", "abc1234", "", undefined, "A".repeat(40)]) assert.throws(() => exactSha(value));
  for (const value of ["/etc/passwd", "../outside", "a/../b", "a//b", "a\\b", "a\0b", "."]) assert.throws(() => safeRelative(value));
});
test("inventory retains internal links and rejects external, broken and special entries", () => {
  const root = fixture(); fs.mkdirSync(path.join(root, "app"));
  fs.writeFileSync(path.join(root, "app/data"), "fixture");
  fs.symlinkSync("data", path.join(root, "app/alias"));
  assert.equal(inventory(root)["app/alias"].target, "data");
  const outside = fixture(); fs.mkdirSync(path.join(outside, "app"));
  fs.symlinkSync("/etc/passwd", path.join(outside, "app/escape")); assert.throws(() => inventory(outside));
  const broken = fixture(); fs.mkdirSync(path.join(broken, "app"));
  fs.symlinkSync("missing", path.join(broken, "app/broken")); assert.throws(() => inventory(broken));
  const extra = fixture(); fs.writeFileSync(path.join(extra, ".env"), "synthetic"); assert.throws(() => inventory(extra));
});
test("verification rejects tampering, missing files, extra files and wrong source", () => {
  const root = fixture();
  for (const name of ["runtime", "app/public", "bin", "tools"]) fs.mkdirSync(path.join(root, name), { recursive: true });
  for (const name of ["runtime/node", "app/boot.js", "app/document-parser-child.js", "app/public/index.html", "bin/fde", "tools/parser-probe.mjs"])
    fs.writeFileSync(path.join(root, name), "synthetic");
  const manifest = { format: "fde-integration-v1", channel: "integration", commit: "a".repeat(40), sourceTree: "b".repeat(40),
    nativeModules: [{ name: "better-sqlite3" }, { name: "@napi-rs/canvas-linux-x64-gnu" }], systemLibraries: [{ name: "libc.so.6" }], files: inventory(root) };
  fs.writeFileSync(path.join(root, "release-manifest.json"), JSON.stringify(manifest));
  assert.equal(verifyRelease(root).commit, manifest.commit);
  assert.throws(() => verifyRelease(root, { commit: "c".repeat(40) }));
  fs.writeFileSync(path.join(root, "app/boot.js"), "tampered"); assert.throws(() => verifyRelease(root));
  fs.writeFileSync(path.join(root, "app/boot.js"), "synthetic");
  fs.renameSync(path.join(root, "runtime/node"), path.join(root, "runtime/unexpected")); assert.throws(() => verifyRelease(root));
});
test("runtime closure retains nested versions, peer context and internal relative links", () => {
  const root = fixture(), dest = fixture();
  fs.mkdirSync(path.join(root, "node_modules/.pnpm/a/node_modules/a"), { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules/.pnpm/b/node_modules/string_decoder"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: { a: "1" } }));
  fs.writeFileSync(path.join(root, "node_modules/.pnpm/a/node_modules/a/package.json"), JSON.stringify({ name: "a", version: "1", dependencies: { string_decoder: "2" } }));
  fs.writeFileSync(path.join(root, "node_modules/.pnpm/b/node_modules/string_decoder/package.json"), JSON.stringify({ name: "string_decoder", version: "2" }));
  fs.symlinkSync(".pnpm/a/node_modules/a", path.join(root, "node_modules/a"));
  fs.symlinkSync("../../b/node_modules/string_decoder", path.join(root, "node_modules/.pnpm/a/node_modules/string_decoder"));
  const result = copyRuntimeDependencies(root, dest); assert.equal(result.length, 2);
  const a = fs.realpathSync(path.join(dest, "node_modules/a"));
  assert.equal(JSON.parse(fs.readFileSync(path.join(a, "node_modules/string_decoder/package.json"))).version, "2");
  inventory(dest);
  const missing = fixture(); fs.mkdirSync(path.join(missing, "node_modules"));
  fs.writeFileSync(path.join(missing, "package.json"), JSON.stringify({ dependencies: { missing: "1" } }));
  assert.throws(() => copyRuntimeDependencies(missing, fixture()), /Missing project runtime/);
});
