import { drizzle } from "drizzle-orm/better-sqlite3";
import Database from "better-sqlite3";
import * as schema from "@db/schema";
import * as relations from "@db/relations";
import { migrateGithubOAuthSchema } from "../services/githubOAuthSchema";
import { migrateStaffSchema } from "../services/staffSchema";

const fullSchema = { ...schema, ...relations };

const DB_PATH = process.env.DATABASE_PATH || "fde_training.db";

let instance: ReturnType<typeof drizzle<typeof fullSchema>>;
let sqliteClient: Database.Database;

export type AppDatabase = ReturnType<typeof drizzle<typeof fullSchema>>;
export type AppTransaction = Parameters<Parameters<AppDatabase["transaction"]>[0]>[0];

type PragmaClient = Pick<Database.Database, "pragma">;

export function configureSqliteClient(client: PragmaClient) {
  client.pragma("foreign_keys = ON");
  client.pragma("busy_timeout = 5000");
  client.pragma("journal_mode = WAL");
  client.pragma("synchronous = NORMAL");
}

export function getSqliteClient() {
  if (!sqliteClient) {
    sqliteClient = new Database(DB_PATH);
    configureSqliteClient(sqliteClient);
    try {
      migrateGithubOAuthSchema(sqliteClient);
    } catch {
      // 容错防止纯测试环境空库提前访问
    }
    // 人员库历史结构自愈：空库时内部直接返回，不依赖 users 等表。
    migrateStaffSchema(sqliteClient);
  }
  return sqliteClient;
}

export function getDb() {
  if (!instance) {
    instance = drizzle(getSqliteClient(), { schema: fullSchema });
  }
  return instance;
}
