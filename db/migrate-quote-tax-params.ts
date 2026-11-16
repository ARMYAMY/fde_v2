/**
 * 税费与核算参数升级迁移（幂等，可重复执行）：
 * 在价目表里补齐四税目与软/硬双红线参数，并把旧默认 21.75 天/月 换成 20 天/月。
 *
 * 迁移方式沿用「价目表版本化」：新版本 v+1 写入新参数并启用，旧版本置为 retired，
 * 不原地修改历史版本。已有自定义值一律保留，只做三类变更：
 * - 缺失的新字段按默认值补齐（软件 13%、退税后实际税负 3%、综合附加 0.8%、印花 0.03%、硬件红线 8%）；
 * - daysPerMonth 恰为旧默认 21.75 时改为 20；
 * - marginFloorPercent 恰为旧 schema 默认 0 时改为 35。
 *
 * 运行：./node_modules/.bin/tsx db/migrate-quote-tax-params.ts
 * 顺序：先于 dist 发布执行（或发布后立即执行，再刷新页面）；回滚：在价目表界面重新启用旧版本。
 */
import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import path from "node:path";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");

const DEFAULTS = {
  hardwareMarginFloorPercent: 8,
  softwareLicenseTaxPercent: 13,
  softwareEffectiveTaxPercent: 3,
  surchargeAndStampPercent: 0.8,
  stampDutyPercent: 0.03,
};

type Settings = Record<string, unknown> & {
  daysPerMonth?: number;
  marginFloorPercent?: number;
};

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(item => stableStringify(item)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
}

const hashRules = (rules: unknown) => createHash("sha256").update(stableStringify(rules)).digest("hex");

type BookRow = {
  id: number;
  name: string;
  version: number;
  rulesJson: string;
  createdBy: number;
};

const db = new Database(DB_PATH);
let migrated = 0;
try {
  const books = db
    .prepare("SELECT id, name, version, rules_json AS rulesJson, created_by AS createdBy FROM quote_price_books WHERE status = 'active'")
    .all() as BookRow[];
  if (books.length === 0) console.log(`[migrate-quote-tax-params] db=${DB_PATH} 无需迁移：没有生效中的价目表`);

  const insertBook = db.prepare(`
    INSERT INTO quote_price_books (name, version, status, currency, rules_json, content_hash, note, created_by, created_at, activated_at)
    VALUES (?, ?, 'active', 'CNY', ?, ?, ?, ?, ?, ?)
  `);
  const retireBook = db.prepare("UPDATE quote_price_books SET status = 'retired', retired_at = ? WHERE id = ?");
  const maxVersion = db.prepare("SELECT MAX(version) AS version FROM quote_price_books WHERE name = ?");

  for (const book of books) {
    let rules: { projectSettings?: Settings };
    try {
      rules = JSON.parse(book.rulesJson) as { projectSettings?: Settings };
    } catch {
      console.warn(`[migrate-quote-tax-params] 价目表 ${book.id} JSON 无法解析，已跳过`);
      continue;
    }
    const current: Settings = rules.projectSettings ?? {};
    const next: Settings = { ...current };
    let changed = false;
    for (const [key, value] of Object.entries(DEFAULTS)) {
      if (next[key] === undefined) {
        next[key] = value;
        changed = true;
      }
    }
    if (next.daysPerMonth === 21.75) {
      next.daysPerMonth = 20;
      changed = true;
    }
    if (next.marginFloorPercent === 0) {
      next.marginFloorPercent = 35;
      changed = true;
    }
    if (!changed) continue;

    const nextRules = JSON.stringify({ ...rules, projectSettings: next });
    const version = ((maxVersion.get(book.name) as { version: number | null } | undefined)?.version ?? book.version) + 1;
    const now = Math.floor(Date.now() / 1000); // drizzle timestamp 模式按秒存储
    const apply = db.transaction(() => {
      insertBook.run(book.name, version, nextRules, hashRules(nextRules), "税费参数升级：四税目、软硬双红线、人月 20 天", book.createdBy, now, now);
      retireBook.run(now, book.id);
    });
    apply();
    migrated += 1;
    console.log(`[migrate-quote-tax-params] ${book.name} v${book.version} → v${version}（新版本已启用，旧版本已退休）`);
  }
} finally {
  db.close();
}
console.log(`[migrate-quote-tax-params] db=${DB_PATH} migrated=${migrated}`);
