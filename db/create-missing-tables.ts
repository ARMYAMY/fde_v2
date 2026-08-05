import "dotenv/config";
import mysql from "mysql2/promise";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL not set");
  const conn = await mysql.createConnection(url);

  await conn.query(`
    CREATE TABLE IF NOT EXISTS poc_scenarios (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      customer_id BIGINT UNSIGNED NOT NULL,
      name VARCHAR(255) NOT NULL,
      goal TEXT,
      success_criteria JSON,
      steps JSON,
      key_points JSON,
      likely_questions JSON,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW() ON UPDATE NOW(),
      INDEX idx_poc_customer (customer_id)
    )
  `);
  console.log("Created poc_scenarios");

  await conn.query(`
    CREATE TABLE IF NOT EXISTS stakeholders (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      customer_id BIGINT UNSIGNED NOT NULL,
      role VARCHAR(100) NOT NULL,
      speaker VARCHAR(100),
      influence VARCHAR(20) NOT NULL DEFAULT 'medium',
      attitude VARCHAR(50),
      concerns JSON,
      evidence_quote TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW() ON UPDATE NOW(),
      INDEX idx_stakeholder_customer (customer_id)
    )
  `);
  console.log("Created stakeholders");

  await conn.end();
  console.log("Done!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
