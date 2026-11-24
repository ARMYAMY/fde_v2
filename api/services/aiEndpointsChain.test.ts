import { afterAll, afterEach, expect, it, vi } from "vitest";
import { createCipheriv, randomBytes } from "node:crypto";

/**
 * 多连接链路解析：首选连接 → 同连接兜底模型 → 下一条连接。
 * 这一层不发起真实请求，只验证「顺序、跳过、全停用、旧单连接兼容」四件事。
 */
vi.mock("../queries/connection", async () => {
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const sqlite = new Database(":memory:");
  const db = drizzle(sqlite);
  return { getDb: () => db, getSqliteClient: () => sqlite };
});

import { migrateAiEndpointSchema } from "../../db/ai-endpoint-schema";
import { getSqliteClient } from "../queries/connection";
import { aiAdminSettings, resolveAiChain, resolveAiConfig } from "./aiServiceConfig";

const MASTER = Buffer.alloc(32, 11).toString("base64");
const sqlite = getSqliteClient();

// 测试库用内存 SQLite：单例表按生产迁移同款 DDL 自建，连接表由被测代码按需创建。
sqlite.exec(`CREATE TABLE IF NOT EXISTS ai_service_configs (
  id INTEGER PRIMARY KEY CHECK(id=1),
  enabled INTEGER NOT NULL,
  encrypted_key TEXT, nonce TEXT, auth_tag TEXT,
  base_url TEXT, model TEXT,
  thinking_enabled INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL,
  checks_json TEXT, checked_at INTEGER,
  updated_by INTEGER NOT NULL, updated_at INTEGER NOT NULL);`);

function encrypt(plain: string) {
  const key = Buffer.from(MASTER, "base64");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return {
    encryptedKey: body.toString("base64"),
    nonce: nonce.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
  };
}

type Seed = {
  label: string;
  model: string;
  fallbackModel?: string;
  priority: number;
  enabled?: boolean;
};

function seed(endpoints: Seed[]) {
  vi.stubEnv("AI_CONFIG_ENCRYPTION_KEY", MASTER);
  migrateAiEndpointSchema(sqlite);
  sqlite.exec("DELETE FROM ai_model_endpoints; DELETE FROM ai_service_configs;");
  const insert = sqlite.prepare(
    "INSERT INTO ai_model_endpoints (label, base_url, encrypted_key, nonce, auth_tag, model, fallback_model, priority, enabled, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, unixepoch())"
  );
  for (const endpoint of endpoints) {
    const cipher = encrypt(`test-only-key-${endpoint.label}`);
    insert.run(
      endpoint.label,
      "https://gateway.example.test",
      cipher.encryptedKey,
      cipher.nonce,
      cipher.authTag,
      endpoint.model,
      endpoint.fallbackModel || null,
      endpoint.priority,
      endpoint.enabled === false ? 0 : 1
    );
  }
  sqlite
    .prepare(
      "INSERT INTO ai_service_configs (id, enabled, thinking_enabled, version, updated_by, updated_at) VALUES (1, 1, 1, 7, 1, unixepoch())"
    )
    .run();
}

afterEach(() => vi.unstubAllEnvs());
afterAll(() => sqlite.close());

it("按优先级串联连接，并在每条连接内先首选模型再兜底模型", () => {
  seed([
    { label: "主网关", model: "qwen3.8-27b", fallbackModel: "deepseek-v4.1", priority: 0 },
    { label: "备用网关", model: "glm-5.3", priority: 1 },
    { label: "停用网关", model: "never-used", priority: 2, enabled: false },
  ]);
  const chain = resolveAiChain();
  expect(chain.map(config => config.model)).toEqual([
    "qwen3.8-27b",
    "deepseek-v4.1",
    "glm-5.3",
  ]);
  expect(resolveAiConfig().model).toBe("qwen3.8-27b");
  const view = aiAdminSettings();
  expect(view.chain.map(step => [step.label, step.model, step.role])).toEqual([
    ["主网关", "qwen3.8-27b", "primary"],
    ["主网关", "deepseek-v4.1", "fallback"],
    ["备用网关", "glm-5.3", "primary"],
  ]);
  // 停用连接保留在管理端视图里，但不进入生效链路。
  expect(view.endpoints.map(endpoint => [endpoint.label, endpoint.enabled])).toEqual([
    ["主网关", true],
    ["备用网关", true],
    ["停用网关", false],
  ]);
});

it("兜底模型与首选模型相同时不重复入链路", () => {
  seed([{ label: "单模型网关", model: "qwen3.8-27b", fallbackModel: "qwen3.8-27b", priority: 0 }]);
  expect(resolveAiChain()).toHaveLength(1);
});

it("连接全部停用时报配置缺失，不偷偷回落到旧单例或环境变量", () => {
  seed([{ label: "被停用", model: "qwen3.8-27b", priority: 0, enabled: false }]);
  vi.stubEnv("LLM_API_KEY", "test-only-env-key");
  expect(() => resolveAiChain()).toThrow(/没有启用的模型连接/);
});

it("没有连接行时兼容旧单连接：环境变量也能单独工作", () => {
  vi.stubEnv("AI_CONFIG_ENCRYPTION_KEY", MASTER);
  migrateAiEndpointSchema(sqlite);
  sqlite.exec("DELETE FROM ai_model_endpoints; DELETE FROM ai_service_configs;");
  vi.stubEnv("LLM_API_KEY", "test-only-env-key");
  vi.stubEnv("LLM_MODEL", "qwen3.8-27b");
  const chain = resolveAiChain();
  expect(chain).toHaveLength(1);
  expect(chain[0]).toMatchObject({ model: "qwen3.8-27b", version: 0 });
  expect(aiAdminSettings().endpoints).toHaveLength(1);
});

it("旧单例（库里有 Key、没有连接行）仍视为已配置，不被误判成未配置", () => {
  vi.stubEnv("AI_CONFIG_ENCRYPTION_KEY", MASTER);
  sqlite.exec("DELETE FROM ai_model_endpoints; DELETE FROM ai_service_configs;");
  const cipher = encrypt("test-only-legacy-key");
  sqlite
    .prepare(
      "INSERT INTO ai_service_configs (id, enabled, encrypted_key, nonce, auth_tag, base_url, model, thinking_enabled, version, updated_by, updated_at) VALUES (1, 1, ?, ?, ?, NULL, 'legacy-model', 1, 3, 1, unixepoch())"
    )
    .run(cipher.encryptedKey, cipher.nonce, cipher.authTag);
  vi.stubEnv("LLM_API_KEY", "");
  expect(aiAdminSettings().state).toBe("configured");
  expect(resolveAiConfig().model).toBe("legacy-model");
});

it("单例被停用时优先级最高：即使连接行还在也一律拒绝调用", () => {
  seed([{ label: "主网关", model: "qwen3.8-27b", priority: 0 }]);
  sqlite.prepare("UPDATE ai_service_configs SET enabled = 0 WHERE id = 1").run();
  expect(() => resolveAiChain()).toThrow(/团队AI已停用/);
  expect(aiAdminSettings().state).toBe("disabled");
});
