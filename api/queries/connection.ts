import { drizzle } from "drizzle-orm/better-sqlite3";
import Database from "better-sqlite3";
import * as schema from "@db/schema";
import * as relations from "@db/relations";

const fullSchema = { ...schema, ...relations };

const DB_PATH = process.env.DATABASE_PATH || "fde_training.db";

let instance: ReturnType<typeof drizzle<typeof fullSchema>>;

export function getDb() {
  if (!instance) {
    const client = new Database(DB_PATH);
    instance = drizzle(client, { schema: fullSchema });
  }
  return instance;
}
