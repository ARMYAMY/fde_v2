import { drizzle } from "drizzle-orm/better-sqlite3";
import Database from "better-sqlite3";
import * as schema from "@db/schema";
import * as relations from "@db/relations";

const fullSchema = { ...schema, ...relations };

const DB_PATH = process.env.DATABASE_PATH || "fde_training.db";

let instance: ReturnType<typeof drizzle<typeof fullSchema>>;
let sqliteClient: Database.Database;

export function getSqliteClient() {
  if (!sqliteClient) {
    sqliteClient = new Database(DB_PATH);
  }
  return sqliteClient;
}

export function getDb() {
  if (!instance) {
    instance = drizzle(getSqliteClient(), { schema: fullSchema });
  }
  return instance;
}
