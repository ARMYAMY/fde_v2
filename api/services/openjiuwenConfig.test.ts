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
import { mergeTargetsForSave, openJiuwenStatus, resolveContractShortCode, resolveOpenJiuwenConfig, resolveOpenJiuwenDataLink, resolveOpenJiuwenMemoryBridge } from "./openjiuwenConfig";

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

it("数据目录多来源：库内数组优先，旧单值与 env 兜底", () => {
  const db = getSqliteClient();
  migrateOpenJiuwenConfig(db);
  db.prepare("DELETE FROM openjiuwen_configs").run();
  vi.stubEnv("OPENJIUWEN_KNOWLEDGE_ID", "kb-env");
  vi.stubEnv("OPENJIUWEN_MEMORY_REPO_ID", "repo-env");
  expect(resolveOpenJiuwenDataLink()).toMatchObject({
    knowledgeBases: [{ id: "kb-env", label: "知识库 1" }],
    memoryRepositories: [{ id: "repo-env", label: "记忆库 1" }],
  });

  db.prepare("INSERT INTO openjiuwen_configs (id, enabled, updated_at, knowledge_targets_json, memory_targets_json) VALUES (1, 1, unixepoch(), ?, ?)")
    .run(
      JSON.stringify([{ id: "kb-a", label: "知识库 A" }, { id: "kb-a", label: "重复项" }, { id: "kb-b", label: "" }]),
      JSON.stringify([{ id: "repo-a", label: "记忆库 A" }]),
    );
  expect(resolveOpenJiuwenDataLink()).toMatchObject({
    knowledgeBases: [{ id: "kb-a", label: "知识库 A" }, { id: "kb-b", label: "kb-b" }],
    memoryRepositories: [{ id: "repo-a", label: "记忆库 A" }],
  });

  db.prepare("UPDATE openjiuwen_configs SET knowledge_targets_json = '{bad json', knowledge_id = 'kb-old', memory_targets_json = NULL, memory_repository_id = 'repo-old' WHERE id = 1").run();
  expect(resolveOpenJiuwenDataLink()).toMatchObject({
    knowledgeBases: [{ id: "kb-old", label: "知识库 1" }],
    memoryRepositories: [{ id: "repo-old", label: "记忆库 1" }],
  });
});

it("旧客户端未提交来源字段时保留多来源，显式空值才清除", () => {
  const current = [{ id: "kb-a", label: "知识库 A" }, { id: "kb-b", label: "知识库 B" }];
  expect(mergeTargetsForSave(current, undefined, undefined, "知识库 1")).toEqual(current);
  expect(mergeTargetsForSave(current, [], undefined, "知识库 1")).toEqual([]);
  expect(mergeTargetsForSave(current, undefined, "kb-old", "知识库 1")).toEqual([{ id: "kb-old", label: "知识库 1" }]);
  expect(mergeTargetsForSave(current, [{ id: "kb-a", label: "A" }, { id: "kb-a", label: "重复" }], undefined, "知识库 1")).toEqual([{ id: "kb-a", label: "A" }]);
});

it("桥接 URL 与 Token 不允许跨来源混配", () => {
  const db = getSqliteClient();
  migrateOpenJiuwenConfig(db);
  vi.stubEnv("OPENJIUWEN_MEMORY_BRIDGE_URL", "http://bridge-env.test");
  vi.stubEnv("OPENJIUWEN_MEMORY_BRIDGE_TOKEN", "env-token");
  db.prepare("UPDATE openjiuwen_configs SET enabled = 1, memory_bridge_url = 'http://bridge-db.test', updated_at = unixepoch() WHERE id = 1").run();
  expect(resolveOpenJiuwenMemoryBridge()).toBeNull();

  db.prepare("UPDATE openjiuwen_configs SET memory_bridge_url = NULL WHERE id = 1").run();
  expect(resolveOpenJiuwenMemoryBridge()).toEqual({ url: "http://bridge-env.test", token: "env-token" });
});
