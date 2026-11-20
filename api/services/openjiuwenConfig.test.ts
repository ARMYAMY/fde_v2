import { afterAll, afterEach, expect, it, vi } from "vitest";
import { migrateOpenJiuwenConfig } from "../../db/openjiuwen-config-schema";

vi.mock("../queries/connection", async () => {
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const sqlite = new Database(":memory:");
  const db = drizzle(sqlite);
  return { getDb: () => db, getSqliteClient: () => sqlite };
});

import { getSqliteClient } from "../queries/connection";
import { openJiuwenStatus, resolveContractShortCode, resolveOpenJiuwenConfig } from "./openjiuwenConfig";

afterEach(() => vi.unstubAllEnvs());
afterAll(() => getSqliteClient().close());

it("uses environment settings until an explicit database disable takes precedence", () => {
  vi.stubEnv("OPENJIUWEN_AUTH_BASE", "https://auth.example.test");
  vi.stubEnv("OPENJIUWEN_REALM", "test");
  vi.stubEnv("OPENJIUWEN_CLIENT_ID", "client");
  vi.stubEnv("OPENJIUWEN_CLIENT_SECRET", "fixture");
  vi.stubEnv("OPENJIUWEN_GATEWAY", "https://gateway.example.test");
  vi.stubEnv("OPENJIUWEN_AGENT_SHORT_CODE", "test-agent");
  vi.stubEnv("OPENJIUWEN_CONTRACT_SHORT_CODE", "test-contract");
  vi.stubEnv("OPENJIUWEN_WORKSPACE_ID", "test-workspace");
  const db = getSqliteClient();
  migrateOpenJiuwenConfig(db);
  expect(openJiuwenStatus()).toMatchObject({ state: "enabled", source: "env" });
  expect(resolveOpenJiuwenConfig()?.shortCode).toBe("test-agent");
  expect(resolveContractShortCode()).toBe("test-contract");

  db.prepare("INSERT INTO openjiuwen_configs (id, enabled, updated_at, auth_base) VALUES (1, 0, unixepoch(), ?)").run("https://saved.example.test");
  expect(openJiuwenStatus()).toMatchObject({ state: "disabled", source: "database", authBase: "https://saved.example.test" });
  expect(resolveOpenJiuwenConfig()).toBeNull();
  expect(resolveContractShortCode()).toBeNull();
});
