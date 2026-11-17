#!/usr/bin/env node
/**
 * fde_v2 变更范围门禁（解决“并行 lane 互相覆盖 / 提交夹带他人改动”的高频返工）。
 *
 * 用法：
 *   node scripts/preflight-gate.mjs --init --scope "src/pages/AiMiddle.tsx,src/components/audit,api/routers/openjiuwen.ts,db/openjiuwen-call-schema.ts"
 *   node scripts/preflight-gate.mjs --scope "..." [--tests=path1,path2 | --tests=full | --tests=skip] [--skip-build] [--skip-check]
 *
 * 原理：任务开始时把当前工作区所有 dirty 文件的哈希写入基线（其他 lane 的在途改动被冻结）；
 * 收尾时只把“相对基线发生变化”的文件视为本次改动，要求全部落在 --scope 内；
 * 再跑冲突标记扫描 + tsc + build + 指定测试，结果写 evidence 报告。
 */
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const flags = new Map();
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (!arg.startsWith("--")) continue;
  const [key, inline] = arg.slice(2).split("=");
  if (inline !== undefined) flags.set(key, inline);
  else if (i + 1 < args.length && !args[i + 1].startsWith("--")) { flags.set(key, args[i + 1]); i += 1; }
  else flags.set(key, true);
}

function sh(cmd, opts = {}) {
  return execSync(cmd, { stdio: "pipe", encoding: "utf8", ...opts });
}

const repo = sh("git rev-parse --show-toplevel").trim();
const evidenceDir = path.resolve(repo, "..", "quality-gate");
const baselinePath = path.join(evidenceDir, "baseline.json");
const runDir = path.join(evidenceDir, "runs");
fs.mkdirSync(runDir, { recursive: true });

const scope = String(flags.get("scope") ?? "")
  .split(",")
  .map(item => item.trim().replace(/\\/g, "/"))
  .filter(Boolean);

function hashFile(file) {
  const abs = path.join(repo, file);
  if (!fs.existsSync(abs)) return "DELETED";
  return createHash("sha256").update(fs.readFileSync(abs)).digest("hex");
}

/** 运行期噪声：数据库 WAL/SHM、日志、构建产物与门禁自身报告，不参与 scope 判定。 */
const RUNTIME_NOISE = [/[.](db-(wal|shm|journal))$/i, /(^|[/])quality-gate[/]/, /(^|[/])ui-smoke[/]/, /[.]log$/i, /(^|[/])dist[/]/];

function isRuntimeNoise(file) {
  return RUNTIME_NOISE.some(pattern => pattern.test(file));
}

function dirtyEntries() {
  const out = sh("git status --porcelain=v1 -uall", { cwd: repo });
  const entries = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const raw = line.slice(3).trim();
    const file = raw.includes(" -> ") ? raw.split(" -> ").pop().trim() : raw;
    const normalized = file.split("\\").join("/");
    if (!isRuntimeNoise(normalized)) entries.push(normalized);
  }
  return entries;
}

function snapshot() {
  const files = {};
  for (const file of dirtyEntries()) files[file] = hashFile(file);
  return { createdAt: new Date().toISOString(), files };
}

if (flags.get("init")) {
  if (!scope.length) {
    console.error("--init 需要同时给 --scope（本次任务允许改动的文件/目录前缀，逗号分隔）");
    process.exit(2);
  }
  const data = { ...snapshot(), scope };
  if (fs.existsSync(baselinePath)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    fs.copyFileSync(baselinePath, path.join(runDir, `baseline-${stamp}.json`));
  }
  fs.writeFileSync(baselinePath, JSON.stringify(data, null, 2));
  console.log(`基线已写入 ${baselinePath}（已冻结 ${Object.keys(data.files).length} 个在途文件；重置会留档）`);
  process.exit(0);
}

if (!fs.existsSync(baselinePath)) {
  console.error(`未找到基线 ${baselinePath}。任务开始时先运行：node scripts/preflight-gate.mjs --init --scope "..."`);
  process.exit(2);
}
const baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
const current = snapshot();
const changed = Object.keys(current.files).filter(file => baseline.files[file] !== current.files[file]);

function inScope(file) {
  return scope.some(prefix => file === prefix || file.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`));
}

const outside = changed.filter(file => !inScope(file));
// 反例边界：文件在基线里已有（其他 lane 在途），本次又变了 → 是并行写冲突风险，不是本次越界改写；单独列出要求协调
const concurrentConflicts = outside.filter(file => baseline.files[file] !== undefined);
const trueOutside = outside.filter(file => baseline.files[file] === undefined);
const conflictMarkers = [];
for (const file of changed) {
  const abs = path.join(repo, file);
  if (!fs.existsSync(abs)) continue;
  const text = fs.readFileSync(abs, "utf8");
  if (/^(<<<<<<<|=======|>>>>>>>)/m.test(text)) conflictMarkers.push(file);
}

const results = [];
function run(label, cmd, skip) {
  if (skip) { results.push({ label, status: "SKIPPED" }); return true; }
  try {
    const started = Date.now();
    sh(cmd, { cwd: repo, stdio: "inherit" });
    results.push({ label, status: "PASS", ms: Date.now() - started });
    return true;
  } catch (error) {
    results.push({ label, status: "FAIL", ms: 0, exit: error.status ?? 1 });
    return false;
  }
}

let ok = trueOutside.length === 0 && concurrentConflicts.length === 0 && conflictMarkers.length === 0;
if (trueOutside.length) {
  console.error("[X] 越界: " + trueOutside.length + " 个文件不在 scope 内且不在开工基线中:");
  for (const f of trueOutside) console.error("  - " + f);
}
if (concurrentConflicts.length) {
  console.error("[!] 并行写冲突风险: " + concurrentConflicts.length + " 个文件是其他 lane 在途文件，本次也发生了变化，提交前必须协调:");
  for (const f of concurrentConflicts) console.error("  - " + f);
}
if (conflictMarkers.length) console.error(`❌ 发现冲突标记：\n${conflictMarkers.map(f => "  - " + f).join("\n")}`);

if (ok) {
  ok = run("tsc", "pnpm check", Boolean(flags.get("skip-check"))) && ok;
  ok = run("build", "pnpm build", Boolean(flags.get("skip-build"))) && ok;
  const tests = String(flags.get("tests") ?? "");
  if (tests === "full") ok = run("tests(full)", "node node_modules/vitest/vitest.mjs run", false) && ok;
  else if (tests && tests !== "skip") ok = run("tests(targeted)", `node node_modules/vitest/vitest.mjs run ${tests.split(",").join(" ")}`, false) && ok;
  else results.push({ label: "tests", status: "SKIPPED" });
}

const reportPath = path.join(runDir, `${new Date().toISOString().replace(/[:.]/g, "-")}.md`);
fs.writeFileSync(reportPath, [
  `# 变更门禁报告`,
  ``,
  `- 时间：${new Date().toISOString()}`,
  `- 基线：${baseline.createdAt}（冻结 ${Object.keys(baseline.files).length} 个在途文件）`,
  `- scope：${scope.join(", ") || "（未配置）"}`,
  `- 本次变化：${changed.length} 个文件`,
  `- 越界：${outside.length ? outside.join("、") : "无"}`,
  `- 冲突标记：${conflictMarkers.length ? conflictMarkers.join("、") : "无"}`,
  `- 结果：${ok ? "PASS" : "FAIL"}`,
  ``,
  `| 检查 | 结果 | 耗时 |`,
  `|---|---|---|`,
  ...results.map(item => `| ${item.label} | ${item.status} | ${item.ms ?? "-"}ms |`),
  ``,
  `## 本次变化文件`,
  ...changed.map(file => `- ${file}`),
].join("\n"), "utf8");
console.log(`报告：${reportPath}`);
process.exit(ok ? 0 : 1);
