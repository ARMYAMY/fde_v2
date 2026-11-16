/**
 * 税目升级迁移（幂等，可重复执行）：
 * 1) 把历史报价修订里的 taxCategory 别名 service / hardware 归一化为 service_6 / hardware_13；
 * 2) 同步修改不可变修订的 input_json 与 breakdown_json.config，保证详情页、复算与导出读取一致。
 *
 * 只改税目字符串，不改金额、折扣、成本与审批状态；未知税目值原样保留并打印告警。
 *
 * 运行：./node_modules/.bin/tsx db/migrate-quote-tax-category.ts
 * 回滚：重放旧备份库；本迁移不改变表结构，回滚不影响服务启动。
 */
import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const ALIASES: Record<string, string> = { service: "service_6", hardware: "hardware_13" };
const KNOWN = new Set(["service_6", "hardware_13", "software_license_13", "tech_dev_0"]);

type Counters = { revisions: number; items: number; unknown: number; skipped: number };

function normalizeItem(value: unknown, counters: Counters): boolean {
  if (!value || typeof value !== "object") return false;
  const item = value as { taxCategory?: unknown };
  if (typeof item.taxCategory !== "string") return false;
  if (KNOWN.has(item.taxCategory)) return false;
  const mapped = ALIASES[item.taxCategory];
  if (!mapped) {
    counters.unknown += 1;
    return false;
  }
  item.taxCategory = mapped;
  counters.items += 1;
  return true;
}

function normalizeConfig(value: unknown, counters: Counters): boolean {
  if (!value || typeof value !== "object") return false;
  const config = value as { mixedItems?: unknown };
  if (!Array.isArray(config.mixedItems)) return false;
  let changed = false;
  for (const item of config.mixedItems) if (normalizeItem(item, counters)) changed = true;
  return changed;
}

const db = new Database(DB_PATH);
const counters: Counters = { revisions: 0, items: 0, unknown: 0, skipped: 0 };
try {
  const rows = db
    .prepare("SELECT id, input_json AS inputJson, breakdown_json AS breakdownJson FROM quote_revisions")
    .all() as Array<{ id: number; inputJson: string; breakdownJson: string }>;

  const update = db.prepare("UPDATE quote_revisions SET input_json = ?, breakdown_json = ? WHERE id = ?");
  const apply = db.transaction(() => {
    for (const row of rows) {
      let input: unknown;
      let breakdown: unknown;
      try {
        input = JSON.parse(row.inputJson);
        breakdown = JSON.parse(row.breakdownJson);
      } catch {
        counters.skipped += 1;
        console.warn(`[migrate-quote-tax-category] 修订 ${row.id} JSON 无法解析，已跳过`);
        continue;
      }
      let changed = normalizeConfig(input, counters);
      const breakdownConfig = (breakdown as { config?: unknown } | null)?.config;
      if (breakdownConfig && normalizeConfig(breakdownConfig, counters)) changed = true;
      if (!changed) continue;
      update.run(JSON.stringify(input), JSON.stringify(breakdown), row.id);
      counters.revisions += 1;
    }
  });
  apply();
} finally {
  db.close();
}

console.log(`[migrate-quote-tax-category] db=${DB_PATH} revisions=${counters.revisions} items=${counters.items} unknown=${counters.unknown} skipped=${counters.skipped}`);
