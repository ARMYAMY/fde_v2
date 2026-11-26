#!/usr/bin/env node
/**
 * fde_v2 数据库护栏（解决“生产库被旧库覆盖 / 迁移数回退”的事故）。
 *
 * 用法：
 *   node scripts/db-guard.mjs --db=fde_training.db --min-migrations=27 --min-tables=100 [--json]
 *
 * 默认阈值取 2026-11-22 仓库基线（27 迁移 / 100 表）；目标环境版本更新后必须显式抬高。
 *
 * 检查：integrity_check / quick_check、schema_migrations 数量与最近 ID、表数量、WAL 大小。
 * 任一不达标 → 退出码 1。生产/测试/本地库都适用；只读打开，不做修复。
 */
import Database from "better-sqlite3";
import fs from "node:fs";

const args = process.argv.slice(2);
const opts = new Map();
for (const arg of args) {
  if (!arg.startsWith("--")) continue;
  const [key, value] = arg.slice(2).split("=");
  opts.set(key, value ?? true);
}

const dbPath = String(opts.get("db") ?? process.env.DATABASE_PATH ?? "fde_training.db");
const minMigrations = Number(opts.get("min-migrations") ?? 27);
const minTables = Number(opts.get("min-tables") ?? 100);

if (!fs.existsSync(dbPath)) {
  console.error(`数据库不存在：${dbPath}`);
  process.exit(2);
}

const result = { db: dbPath, ok: false, checks: {}, problems: [] };
let db;
try {
  db = new Database(dbPath, { readonly: true, fileMustExist: true });
  const integrity = db.pragma("integrity_check");
  const quick = db.pragma("quick_check");
  result.checks.integrity = integrity[0]?.integrity_check ?? "unknown";
  result.checks.quick = quick[0]?.quick_check ?? "unknown";
  if (result.checks.integrity !== "ok") result.problems.push(`integrity_check=${result.checks.integrity}`);
  if (result.checks.quick !== "ok") result.problems.push(`quick_check=${result.checks.quick}`);

  const tableCount = db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get().c;
  result.checks.tables = tableCount;
  if (tableCount < minTables) result.problems.push(`表数量 ${tableCount} < ${minTables}（疑似被旧库覆盖）`);

  let migrations = [];
  try {
    migrations = db.prepare("SELECT id FROM schema_migrations ORDER BY id").all().map(row => row.id);
  } catch {
    result.problems.push("缺少 schema_migrations 表（旧结构库）");
  }
  result.checks.migrations = migrations.length;
  result.checks.lastMigrations = migrations.slice(-5);
  if (migrations.length < minMigrations) result.problems.push(`迁移数 ${migrations.length} < ${minMigrations}（疑似 schema 回退）`);

  const wal = fs.existsSync(`${dbPath}-wal`) ? fs.statSync(`${dbPath}-wal`).size : 0;
  result.checks.walBytes = wal;
  result.ok = result.problems.length === 0;
} catch (error) {
  result.problems.push(`打开失败：${(error && error.message) || String(error)}`);
} finally {
  db?.close();
}

if (opts.get("json")) console.log(JSON.stringify(result, null, 2));
else {
  console.log(`DB=${dbPath} → ${result.ok ? "PASS" : "FAIL"}`);
  console.log(`  integrity=${result.checks.integrity} quick=${result.checks.quick} tables=${result.checks.tables} migrations=${result.checks.migrations}`);
  if (result.checks.lastMigrations) console.log(`  最近迁移：${result.checks.lastMigrations.join(", ")}`);
  if (result.problems.length) console.log(`  问题：\n${result.problems.map(item => "   - " + item).join("\n")}`);
}
process.exit(result.ok ? 0 : 1);
