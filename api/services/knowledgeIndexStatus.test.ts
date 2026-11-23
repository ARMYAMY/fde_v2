/**
 * #49 回归：知识索引 schema 就绪检测、未初始化降级、共享 DDL 幂等与旧 FTS 升级。
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";

const connection = vi.hoisted(() => ({ sqlite: null as Database.Database | null }));
vi.mock("../queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(":memory:");
  connection.sqlite = sqlite;
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import { appRouter } from "../router";
import {
  ensureKnowledgeSchema,
  inspectKnowledgeSchema,
  KNOWLEDGE_MIGRATION_ID,
} from "@db/knowledge-schema";
import { getKnowledgeIndexStatus } from "./knowledgeIndex";

function caller() {
  return appRouter.createCaller({
    user: { id: 1, username: "knowledge-fixture", displayName: null, role: "admin" },
    req: new Request("http://fixture.invalid"),
    resHeaders: new Headers(),
  });
}

afterAll(() => connection.sqlite?.close());

describe("knowledge index readiness without initialized tables", () => {
  it("returns a readable not-ready status instead of throwing, and the status procedure resolves", async () => {
    const status = getKnowledgeIndexStatus();
    expect(status).toMatchObject({
      ready: false,
      totalChunks: 0,
      sourceChunks: 0,
      pendingSync: null,
      lastRebuildAt: null,
      fts5: false,
    });
    expect(status.hint).toContain("migrate-knowledge");

    const procedureResult = await caller().knowledgeBase.status();
    expect(procedureResult).toMatchObject({ ready: false, totalChunks: 0, fts5: false });
    expect(procedureResult.hint).toContain("migrate-knowledge");
  });

  it("degrades ask and rebuild with a readable hint rather than a 500", async () => {
    const ask = await caller().knowledgeBase.ask({ query: "客户有哪些风险" });
    expect(ask.sources).toEqual([]);
    expect(ask.degraded).toBe(true);
    expect(ask.answer).toContain("migrate-knowledge");

    const rebuild = await caller().knowledgeBase.rebuild();
    expect(rebuild.success).toBe(false);
    expect(rebuild.hint).toContain("migrate-knowledge");
  });
});

describe("shared ensureKnowledgeSchema", () => {
  it("is idempotent and keeps indexed chunks and the FTS index", () => {
    const db = new Database(":memory:");
    try {
      const first = ensureKnowledgeSchema(db);
      expect(first.tablesReady).toBe(true);
      expect(first.trigram).toBe(true);

      const inserted = db.prepare(`
        INSERT INTO knowledge_chunks (
          source_key, source_type, source_id, title, content, content_hash
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run("pain_point:1:0", "pain_point", 1, "甲公司 · 痛点", "交付周期太长", "hash-1");
      db.prepare("INSERT INTO knowledge_chunks_fts(rowid, title, content) VALUES (?, ?, ?)")
        .run(Number(inserted.lastInsertRowid), "甲公司 · 痛点", "交付周期太长");

      const second = ensureKnowledgeSchema(db);
      expect(second.tablesReady).toBe(true);
      expect(second.trigram).toBe(true);
      expect(
        db.prepare("SELECT count(*) AS n FROM knowledge_chunks").get(),
      ).toEqual({ n: 1 });
      expect(
        db.prepare("SELECT count(*) AS n FROM knowledge_chunks_fts").get(),
      ).toEqual({ n: 1 });
      expect(
        db.prepare("SELECT count(*) AS n FROM schema_migrations WHERE id = ?")
          .get(KNOWLEDGE_MIGRATION_ID),
      ).toEqual({ n: 1 });
    } finally {
      db.close();
    }
  });

  it("rebuilds a legacy non-trigram FTS without touching knowledge_chunks", () => {
    const db = new Database(":memory:");
    try {
      ensureKnowledgeSchema(db);
      db.prepare(`
        INSERT INTO knowledge_chunks (
          source_key, source_type, source_id, title, content, content_hash
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run("risk:1:0", "risk", 1, "甲公司 · 风险", "数据安全合规风险", "hash-2");

      db.exec(`
        DROP TABLE knowledge_chunks_fts;
        CREATE VIRTUAL TABLE knowledge_chunks_fts USING fts5(
          title, content, tokenize='unicode61'
        );
        INSERT INTO knowledge_chunks_fts(rowid, title, content)
          SELECT id, title, content FROM knowledge_chunks;
      `);
      expect(inspectKnowledgeSchema(db).trigram).toBe(false);

      const upgraded = ensureKnowledgeSchema(db);
      expect(upgraded.trigram).toBe(true);
      expect(
        db.prepare("SELECT count(*) AS n FROM knowledge_chunks").get(),
      ).toEqual({ n: 1 });
      expect(
        db.prepare("SELECT count(*) AS n FROM knowledge_chunks_fts").get(),
      ).toEqual({ n: 1 });
      expect(
        db.prepare("SELECT sql FROM sqlite_master WHERE name = 'knowledge_chunks_fts'")
          .get() as { sql: string },
      ).toMatchObject({ sql: expect.stringContaining("trigram") });
      expect(db.pragma("quick_check", { simple: true })).toBe("ok");
    } finally {
      db.close();
    }
  });
});
