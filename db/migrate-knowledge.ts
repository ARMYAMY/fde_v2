/**
 * AI 赋能第二轮：可信知识问答检索表与 FTS5 索引（幂等）。
 *
 * 用法：DATABASE_PATH=/path/to/fde_training.db node dist/migrate-knowledge.js
 *
 * 建表逻辑与运行时共用 db/knowledge-schema.ts：旧库若 FTS 不是 trigram，
 * 会在同一事务里安全重建派生索引，不破坏 knowledge_chunks 原文。
 */
import Database from "better-sqlite3";
import path from "path";
import {
  ensureKnowledgeSchema,
  KNOWLEDGE_MIGRATION_ID,
} from "./knowledge-schema";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const db = new Database(DB_PATH);

try {
  const state = ensureKnowledgeSchema(db);
  const quickCheck = db.pragma("quick_check", { simple: true });
  if (!state.tablesReady || !state.trigram) {
    throw new Error("知识索引表或 trigram FTS 未就绪");
  }
  if (quickCheck !== "ok") throw new Error(`PRAGMA quick_check failed: ${String(quickCheck)}`);
  console.log(`[migrate-knowledge] applied: ${KNOWLEDGE_MIGRATION_ID}`);
  console.log("[migrate-knowledge] fts5=ok tokenize=trigram quick_check=ok");
} finally {
  db.close();
}
