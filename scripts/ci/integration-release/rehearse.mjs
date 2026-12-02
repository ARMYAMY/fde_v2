import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { verifyRelease, sha256 } from "./policy.mjs";

if (process.platform !== "linux" || process.env.FDE_INTEGRATION_CI !== "1" || process.getuid() === 0)
  throw Error("Rehearse only as unprivileged user in offline CI");
const root = "/relocated/fde", data = "/data", node = path.join(root, "runtime/node");
const manifest = verifyRelease(root, { commit: process.env.FDE_RELEASE_COMMIT, sourceTree: process.env.FDE_SOURCE_TREE, runtimeNodeVersion: process.versions.node });
assert.equal(process.versions.node, manifest.runtimeLock.nodeVersion);
for (const absent of ["/source", "/scratch/workspace", "/dependencies", "/opt/node", "/usr/bin/node", "/usr/bin/npm", "/usr/bin/pnpm"])
  assert.equal(fs.existsSync(absent), false, `Build dependency leaked: ${absent}`);
assert.throws(() => fs.writeFileSync(path.join(root, "app/unexpected-write"), "synthetic"));
assert.throws(() => fs.writeFileSync(path.join(root, "runtime/node"), "synthetic"));
fs.mkdirSync(path.join(data, "files")); fs.mkdirSync(path.join(data, "tmp"));
// B refuses group/world-writable database parents. The shared CI mount is
// writable for UID 65534, but the actual database lives in its own private dir.
fs.mkdirSync(path.join(data, "database"), { mode: 0o700 });
assert.equal(fs.statSync(path.join(data, "database")).mode & 0o077, 0);
fs.writeFileSync(path.join(data, "test.env"), "# synthetic integration rehearsal only\n");
const req = createRequire(path.join(root, "package.json"));
const Database = req("better-sqlite3");
const database = new Database(path.join(data, "native.sqlite"));
database.exec("CREATE TABLE probe(value TEXT NOT NULL); INSERT INTO probe VALUES ('portable')");
assert.equal(database.prepare("SELECT value FROM probe").get().value, "portable"); database.close();

const { createCanvas } = req("@napi-rs/canvas");
const canvas = createCanvas(700, 180), ctx = canvas.getContext("2d");
ctx.fillStyle = "white"; ctx.fillRect(0, 0, 700, 180); ctx.fillStyle = "black";
ctx.font = "64px DejaVu Sans"; ctx.fillText("FDE TEST 123", 20, 110);
fs.writeFileSync(path.join(data, "synthetic.png"), canvas.toBuffer("image/png"));
// Minimal stored ZIP fixture: document content is entirely synthetic.
function zip(entries) {
  let offset = 0; const local = [], central = [];
  for (const [name, text] of entries) {
    const n = Buffer.from(name), bytes = Buffer.from(text); let crc = 0xffffffff;
    for (const byte of bytes) { crc ^= byte; for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); }
    crc = (crc ^ 0xffffffff) >>> 0;
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50); h.writeUInt16LE(20, 4); h.writeUInt32LE(crc, 14); h.writeUInt32LE(bytes.length, 18); h.writeUInt32LE(bytes.length, 22); h.writeUInt16LE(n.length, 26);
    local.push(h, n, bytes);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(bytes.length, 20); c.writeUInt32LE(bytes.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, n); offset += h.length + n.length + bytes.length;
  }
  const table = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(table.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, table, end]);
}
fs.writeFileSync(path.join(data, "synthetic.docx"), zip([
  ["[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
  ["_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
  ["word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>FDE portable document fixture</w:t></w:r></w:p></w:body></w:document>'],
]));
const XLSX = req("xlsx"), workbook = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Fixture", "Value"], ["FDE", 123]]), "Sheet1");
XLSX.writeFile(workbook, path.join(data, "synthetic.xlsx"));
function pdf() {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const text = "BT /F1 24 Tf 30 100 Td (FDE portable PDF fixture) Tj ET";
  objects.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  let content = "%PDF-1.4\n"; const offsets = [0];
  objects.forEach((object, i) => { offsets.push(Buffer.byteLength(content)); content += `${i + 1} 0 obj\n${object}\nendobj\n`; });
  const start = Buffer.byteLength(content);
  content += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return content;
}
fs.writeFileSync(path.join(data, "synthetic.pdf"), pdf());
const env = { PATH: "/usr/bin:/bin", HOME: data, TMPDIR: path.join(data, "tmp"), XDG_CACHE_HOME: path.join(data, "tmp/cache"),
  PROJECT_DOCUMENT_PARSER_PATH: path.join(root, "app/document-parser-child.js"),
  DATABASE_PATH: path.join(data, "database/fixture.sqlite"), PROJECT_FILE_ROOT: path.join(data, "files"), DOTENV_CONFIG_PATH: path.join(data, "test.env"),
  APP_SECRET: randomBytes(32).toString("hex"), VISIT_AI_ANALYSIS_ENABLED: "false", FEATURE_PROJECT_MEMORY_WORKER: "false", FEATURE_OPENJIUWEN_MEMORY_AUTO: "false" };
const parsed = [];
for (const [name, kind, expected] of [["synthetic.docx", "docx", "FDE portable"], ["synthetic.xlsx", "spreadsheet", "FDE"], ["synthetic.pdf", "pdf_text", "FDE portable"], ["synthetic.png", "image_ocr", "FDE"]]) {
  const result = spawnSync(node, [path.join(root, "tools/parser-probe.mjs"), path.join(data, name)], { cwd: env.TMPDIR, env, encoding: "utf8", timeout: 120_000, maxBuffer: 4 * 1024 * 1024 });
  if (result.status !== 0) throw Error(`Production parser child failed (${name}): ${result.stderr.slice(-2500)}`);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.parserType, kind); assert.ok(payload.text.includes(expected), `Missing parsed fixture text: ${name}`);
  parsed.push({ name, parserType: payload.parserType, characters: payload.text.length });
}

let bootstrap = { status: "pending-B", reason: "B is absent from this fixed source; no branch borrowing or synthetic SQL substitute" };
if (manifest.bootstrap.available) {
  const tool = path.join(root, "tools/bootstrap/cli.mjs");
  // Read the B tool contract from this exact package; no source dependencies.
  const initEnv = { ...env, FDE_BOOTSTRAP_ADMIN_NAME: "integration-admin", FDE_BOOTSTRAP_ADMIN_PASSWORD: `Fde!8-${randomBytes(24).toString("hex")}` };
  for (const command of ["init", "verify", "init", "verify"]) {
    const result = spawnSync(node, [tool, command], { cwd: data, env: initEnv, encoding: "utf8", timeout: 30_000 });
    if (result.status !== 0) throw Error(`Packaged bootstrap ${command} failed: ${result.stderr.slice(-1000)}`);
  }
  bootstrap = { status: "initialized", login: "pending-C-full-business-acceptance" };
}
const app = spawn(path.join(root, "bin/fde"), [], { cwd: data, env: { ...env, PORT: "18080" }, stdio: ["ignore", "pipe", "pipe"] });
const closed = new Promise(resolve => app.once("close", resolve));
let logs = "";
app.stdout.on("data", b => { logs = (logs + b).slice(-6000); });
app.stderr.on("data", b => { logs = (logs + b).slice(-6000); });
try {
  let response;
  for (let i = 0; i < 200; i++) {
    if (app.exitCode !== null) throw Error(`Packaged app exited: ${logs}`);
    try { response = await fetch("http://127.0.0.1:18080/", { headers: { Accept: "text/html" }, signal: AbortSignal.timeout(500) }); if (response.ok) break; } catch { /* bounded startup wait */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(response?.ok, `App unavailable: ${logs}`);
  const html = await response.text(); assert.ok(html.includes("/assets/"));
  const asset = html.match(/(?:src|href)="(\/assets\/[^" ]+\.(?:js|css))"/)[1];
  assert.equal((await fetch(`http://127.0.0.1:18080${asset}`)).status, 200);
  assert.equal((await fetch("http://127.0.0.1:18080/api/nonexistent")).status, 404);
} finally {
  app.kill("SIGTERM");
  const timer = setTimeout(() => app.kill("SIGKILL"), 5000);
  await closed; clearTimeout(timer);
}
// Read-only package and dependencies must still match after parser and app use.
verifyRelease(root, { commit: manifest.commit, sourceTree: manifest.sourceTree });
const report = { status: "passed", channel: "integration", commit: manifest.commit, sourceTree: manifest.sourceTree,
  runtimeNodeVersion: process.versions.node, uid: process.getuid(), runtimeImageId: process.env.FDE_RUNTIME_IMAGE_ID,
  offline: true, readonlyRelease: true, nativeSqlite: true, canvas: true, parsed, httpStaticAndApi: true, bootstrap,
  manifestSha256: sha256(fs.readFileSync(path.join(root, "release-manifest.json"))),
  osPackagesSha256: sha256(fs.readFileSync("/fde-os-packages.txt")) };
fs.writeFileSync(path.join(data, "rehearsal-report.json"), JSON.stringify(report, null, 2), { flag: "wx" });
console.log(`FDE_INTEGRATION_REHEARSAL ${JSON.stringify(report)}`);
