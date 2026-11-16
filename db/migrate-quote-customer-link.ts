/**
 * 报价↔客户主档关联回填迁移（幂等，可重复执行）：
 * 按客户名规范化模糊匹配 customer_groups，为 customer_group_id IS NULL 的报价回填关联。
 * 只写 quotes.customer_group_id + quote_events 审计事件；不改金额、版本、审批状态、标题、客户名。
 * 未命中的报价保持 NULL（不建误关联），可待主档补录后再次执行。
 *
 * 运行：./node_modules/.bin/tsx db/migrate-quote-customer-link.ts [--dry-run]
 * 生产执行由运维（zcode）负责；执行前备份数据库：
 *   cp fde_training.db fde_training.db.bak-$(date +%Y%m%d-%H%M)
 * 回滚：UPDATE quotes SET customer_group_id = NULL WHERE id IN (<本次 details 的 id 列表>)；
 *   审计事件可保留（quote_events.customer_linked, source=backfill）或按 event_type 删除。
 */
import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const DRY_RUN = process.argv.includes("--dry-run");

const normalizeName = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/[\s ]+/g, "")
    .replace(/[（）]/g, (m) => (m === "（" ? "(" : ")"))
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));

const db = new Database(DB_PATH);
try {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()))");
  const already = db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get("20261116_quote_customer_link_v1");
  const groups = db
    .prepare("SELECT id, name, normalized_name AS normalizedName FROM customer_groups")
    .all() as Array<{ id: number; name: string; normalizedName: string }>;
  const pending = db
    .prepare("SELECT id, quote_no AS quoteNo, customer_name AS customerName FROM quotes WHERE customer_group_id IS NULL")
    .all() as Array<{ id: number; quoteNo: string; customerName: string }>;

  const matches: Array<{ id: number; quoteNo: string; customerName: string; groupId: number; groupName: string }> = [];
  for (const row of pending) {
    const key = normalizeName(row.customerName);
    if (!key) continue;
    const exact = groups.find((g) => g.normalizedName === key);
    const group = exact ?? groups.find((g) => g.normalizedName && (g.normalizedName.includes(key) || key.includes(g.normalizedName)));
    if (group) matches.push({ id: row.id, quoteNo: row.quoteNo, customerName: row.customerName, groupId: group.id, groupName: group.name });
  }

  console.log(`[migrate-quote-customer-link] db=${DB_PATH} dryRun=${DRY_RUN} pending=${pending.length} groups=${groups.length} matched=${matches.length}`);
  for (const m of matches) console.log(`  ${m.quoteNo} 「${m.customerName}」→ 客户主档「${m.groupName}」(#${m.groupId})`);

  if (DRY_RUN || already) {
    if (already) console.log("[migrate-quote-customer-link] 迁移标记已存在（幂等）：无改动。可用 --dry-run 之外的方式查看本次会更新什么。");
    process.exit(0);
  }

  const update = db.prepare("UPDATE quotes SET customer_group_id = ?, updated_at = unixepoch() WHERE id = ? AND customer_group_id IS NULL");
  const insertEvent = db.prepare(
    "INSERT INTO quote_events (quote_id, revision_no, event_type, summary, metadata_json, actor_user_id, created_at) VALUES (?, NULL, 'customer_linked', ?, ?, NULL, unixepoch())"
  );
  db.transaction(() => {
    for (const m of matches) {
      update.run(m.groupId, m.id);
      insertEvent.run(
        m.id,
        `按客户名「${m.customerName}」自动关联客户主档「${m.groupName}」`,
        JSON.stringify({ customerName: m.customerName, customerGroupId: m.groupId, groupName: m.groupName, source: "migration" })
      );
    }
    db.exec("INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261116_quote_customer_link_v1')");
  })();
  console.log(`[migrate-quote-customer-link] applied: updated=${matches.length} rows; rollback ids=[${matches.map((m) => m.id).join(",")}]`);
} finally {
  db.close();
}
