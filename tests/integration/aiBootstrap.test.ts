import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { initializeDatabase, readBootstrapBundle, structureFingerprint, verifyDatabase } from "../../db/bootstrap/initialize";
import { migrateAiEndpointSchema } from "../../db/ai-endpoint-schema";
import { migrateOpenJiuwenConfig, migrateOpenJiuwenRoutes } from "../../db/openjiuwen-config-schema";
import { migrateOpenjiuwenKb } from "../../db/openjiuwen-kb-schema";
import { migrateOpenJiuwenMemory } from "../../db/openjiuwen-memory-schema";

it("prepares AI runtime tables before the initial fingerprint and remains verifiable after existing lazy migrations", () => {
  const directory = path.join(process.env.FDE_TEST_ROOT!, "ai-bootstrap", randomUUID());
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const databasePath = path.join(directory, "fixture.sqlite");
  const bundle = readBootstrapBundle(path.resolve("db/bootstrap"));
  expect(bundle.steps).toContainEqual(expect.objectContaining({ file: "ai-runtime.sql", kind: "schema" }));
  initializeDatabase({ databasePath, bundle, adminUsername: "ai-fixture-admin",
    adminPassword: "Synthetic-AI-Bootstrap-Fixture2026!" });
  const db = new Database(databasePath, { fileMustExist: true });
  try {
    const before = structureFingerprint(db);
    // Execute the real compatibility paths twice. No app workers, model or
    // external requests: this verifies the startup DDL compatibility boundary.
    for (let attempt = 0; attempt < 2; attempt++) {
      migrateAiEndpointSchema(db);
      migrateOpenJiuwenConfig(db);
      migrateOpenJiuwenRoutes(db);
      migrateOpenjiuwenKb(db);
      migrateOpenJiuwenMemory(db);
      expect(structureFingerprint(db)).toBe(before);
    }
    for (const table of ["ai_model_endpoints", "openjiuwen_configs", "openjiuwen_memory_jobs",
      "openjiuwen_kb_docs", "openjiuwen_kb_chunks", "openjiuwen_kb_sync_jobs", "openjiuwen_kb_sync_state"]) {
      expect(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
    expect(db.pragma("index_list(ai_model_endpoints)")).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "idx_ai_model_endpoints_priority" }),
    ]));
    expect(db.pragma("index_list(openjiuwen_kb_sync_jobs)")).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "idx_oj_kb_jobs_key", unique: 1 }),
      expect.objectContaining({ name: "idx_oj_kb_jobs_status" }),
    ]));
    expect(db.pragma("quick_check", { simple: true })).toBe("ok");
    expect(db.pragma("foreign_key_check")).toEqual([]);
  } finally { db.close(); }
  expect(verifyDatabase(databasePath, bundle).status).toBe("verified");
});
