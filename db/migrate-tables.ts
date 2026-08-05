import "dotenv/config";
import mysql from "mysql2/promise";

const TABLES_SQL = `
CREATE TABLE IF NOT EXISTS poc_scenarios (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(255) NOT NULL,
  goal TEXT,
  success_criteria JSON NOT NULL DEFAULT ('[]'),
  steps JSON NOT NULL DEFAULT ('[]'),
  key_points JSON NOT NULL DEFAULT ('[]'),
  likely_questions JSON NOT NULL DEFAULT ('[]'),
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW() ON UPDATE NOW(),
  INDEX idx_poc_customer (customer_id)
);

CREATE TABLE IF NOT EXISTS pain_points (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_id BIGINT UNSIGNED NOT NULL,
  pain TEXT NOT NULL,
  impact TEXT,
  urgency VARCHAR(20) NOT NULL DEFAULT 'medium',
  evidence_quote TEXT,
  evidence_conclusion TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW() ON UPDATE NOW(),
  INDEX idx_pain_customer (customer_id)
);

CREATE TABLE IF NOT EXISTS ai_opportunities (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_id BIGINT UNSIGNED NOT NULL,
  scenario TEXT NOT NULL,
  type VARCHAR(20) NOT NULL DEFAULT 'explicit',
  priority VARCHAR(10) NOT NULL DEFAULT 'P1',
  value TEXT,
  difficulty VARCHAR(50),
  risk TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW() ON UPDATE NOW(),
  INDEX idx_opp_customer (customer_id)
);

CREATE TABLE IF NOT EXISTS talk_tracks (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_id BIGINT UNSIGNED NOT NULL,
  scene VARCHAR(255),
  script TEXT NOT NULL,
  type VARCHAR(50) NOT NULL DEFAULT 'value_guidance',
  intent TEXT,
  risk TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW() ON UPDATE NOW(),
  INDEX idx_talk_customer (customer_id)
);

CREATE TABLE IF NOT EXISTS faq_items (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_id BIGINT UNSIGNED NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  risk VARCHAR(20) NOT NULL DEFAULT 'low',
  needs_internal_confirmation TINYINT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW() ON UPDATE NOW(),
  INDEX idx_faq_customer (customer_id)
);

CREATE TABLE IF NOT EXISTS risk_items (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_id BIGINT UNSIGNED NOT NULL,
  risk TEXT NOT NULL,
  level VARCHAR(20) NOT NULL DEFAULT 'medium',
  category VARCHAR(50) NOT NULL DEFAULT 'general',
  mitigation TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW() ON UPDATE NOW(),
  INDEX idx_risk_customer (customer_id)
);

CREATE TABLE IF NOT EXISTS stakeholders (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_id BIGINT UNSIGNED NOT NULL,
  role VARCHAR(100) NOT NULL,
  speaker VARCHAR(100),
  influence VARCHAR(20) NOT NULL DEFAULT 'medium',
  attitude VARCHAR(50),
  concerns JSON NOT NULL DEFAULT ('[]'),
  evidence_quote TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW() ON UPDATE NOW(),
  INDEX idx_stakeholder_customer (customer_id)
);

CREATE TABLE IF NOT EXISTS open_questions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_id BIGINT UNSIGNED NOT NULL,
  question TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW() ON UPDATE NOW(),
  INDEX idx_q_customer (customer_id)
);
`;

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL not set");

  const conn = await mysql.createConnection(url);

  console.log("Creating tables...");
  const statements = TABLES_SQL.split(";").filter((s) => s.trim());

  for (const stmt of statements) {
    const trimmed = stmt.trim();
    if (!trimmed) continue;
    try {
      await conn.query(trimmed);
      const tableName = trimmed.match(/CREATE TABLE IF NOT EXISTS (\w+)/)?.[1];
      if (tableName) console.log(`  Created/verified table: ${tableName}`);
    } catch (err: unknown) {
      const error = err as { message?: string; code?: string };
      if (error.code === "ER_TABLE_EXISTS_ERROR") {
        console.log(`  Table already exists, skipping`);
      } else {
        console.error(`  Error:`, error.message || error);
      }
    }
  }

  // Check tables
  const [rows] = await conn.query("SHOW TABLES");
  console.log("\nAll tables in database:");
  const tables = (rows as Array<Record<string, string>>).map(
    (r) => Object.values(r)[0]
  );
  tables.forEach((t) => console.log(`  - ${t}`));

  await conn.end();
  console.log("\nDone!");
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
