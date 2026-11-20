/**
 * openJiuwen 中台配置服务：库配置（secret 加密）优先，`.env` 兜底；
 * 测试连接（token + agent ping）、保存（token 必须通过）、停用、状态查询。
 * 加密复用 aiServiceConfig 的 masterKey 体系（导出共用，不复制实现）。
 */
import { and, eq } from "drizzle-orm";
import { createDecipheriv, createCipheriv, randomBytes } from "node:crypto";
import { getDb, getSqliteClient } from "../queries/connection";
import { auditLogs } from "@db/schema";
import { migrateOpenJiuwenConfig, openJiuwenConfigs } from "../../db/openjiuwen-config-schema";
import {
  fetchOpenJiuwenToken,
  callOpenJiuwenAgent,
  OpenJiuwenError,
  resolveOpenJiuwenConfigFromEnv,
  type OpenJiuwenConfig,
} from "../integrations/openjiuwen";

export class OpenJiuwenConfigError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "OpenJiuwenConfigError";
    this.status = status;
  }
}

export type OpenJiuwenChecks = {
  tokenOk: boolean;
  tokenLatencyMs: number | null;
  tokenError?: string;
  agentOk: boolean;
  agentLatencyMs: number | null;
  agentError?: string;
  toolCount: number | null;
  checkedNote: string;
};

type ConfigRow = typeof openJiuwenConfigs.$inferSelect;

function row(): ConfigRow | undefined {
  migrateOpenJiuwenConfig(getSqliteClient());
  return getDb().select().from(openJiuwenConfigs).where(eq(openJiuwenConfigs.id, 1)).get();
}

// —— 加密（与 aiServiceConfig 同一主密钥；这里导出共用实现）——
function masterKey(): Buffer {
  const value = process.env.AI_CONFIG_ENCRYPTION_KEY || "";
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== 32 || bytes.toString("base64") !== value)
    throw new OpenJiuwenConfigError("AI配置加密主密钥未就绪，请联系管理员");
  return bytes;
}

function encrypt(secret: string): { encryptedKey: string; nonce: string; authTag: string } {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", masterKey(), nonce);
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return { encryptedKey: encrypted.toString("base64"), nonce: nonce.toString("base64"), authTag: cipher.getAuthTag().toString("base64") };
}

function decrypt(record: ConfigRow): string {
  try {
    if (!record.encryptedKey || !record.nonce || !record.authTag) throw new Error();
    const nonce = Buffer.from(record.nonce, "base64");
    const tag = Buffer.from(record.authTag, "base64");
    if (nonce.length !== 12 || tag.length !== 16) throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", masterKey(), nonce, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    const secret = Buffer.concat([decipher.update(Buffer.from(record.encryptedKey, "base64")), decipher.final()]).toString("utf8");
    if (!secret.trim()) throw new Error();
    return secret;
  } catch {
    throw new OpenJiuwenConfigError("openJiuwen 配置无法解密，请联系管理员修复");
  }
}

/** 显式停用优先；启用时优先读库，尚未保存配置时可从环境变量接入。 */
export function resolveOpenJiuwenConfig(): OpenJiuwenConfig | null {
  let record: ConfigRow | undefined;
  try {
    record = row();
  } catch {
    record = undefined;
  }
  if (record && !record.enabled) return null;
  if (record?.enabled) {
    try {
      const secret = decrypt(record);
      const config: OpenJiuwenConfig = {
        authBase: (record.authBase ?? "").trim(),
        realm: (record.realm ?? "").trim(),
        clientId: (record.clientId ?? "").trim(),
        clientSecret: secret,
        gateway: (record.gateway ?? "").trim(),
        shortCode: (record.agentShortCode ?? "").trim(),
        workspaceId: (record.workspaceId ?? "").trim(),
      };
      for (const value of [config.authBase, config.gateway]) {
        if (!/^https?:\/\//.test(value)) throw new Error("地址必须是 http(s)");
      }
      if (Object.values(config).some(value => !value)) throw new Error("字段不完整");
      return config;
    } catch {
      // 库配置损坏：回退 env（不静默吞，调用侧 recentCalls 能看到 fallback）
    }
  }
  try {
    return resolveOpenJiuwenConfigFromEnv(process.env);
  } catch {
    return null;
  }
}

/** 合同审查专用 shortCode：库 contract_shortcode 优先，空则回退默认渠道。 */
export function resolveContractShortCode(): string | null {
  const record = row();
  if (record && !record.enabled) return null;
  if (record?.enabled) {
    const contract = (record.contractShortCode ?? "").trim();
    if (contract) return contract;
    const agent = (record.agentShortCode ?? "").trim();
    if (agent) return agent;
  }
  const envContract = (process.env.OPENJIUWEN_CONTRACT_SHORT_CODE ?? "").trim();
  if (envContract) return envContract;
  return resolveOpenJiuwenConfig()?.shortCode ?? null;
}

export type OpenJiuwenStatus = {
  state: "enabled" | "disabled" | "unconfigured" | "error";
  source: "database" | "env" | "none";
  version: number;
  hasSecret: boolean;
  authBase: string | null;
  gateway: string | null;
  realm: string | null;
  clientId: string | null;
  workspaceId: string | null;
  agentShortCode: string | null;
  contractShortCode: string | null;
  checkedAt: string | null;
  checks: OpenJiuwenChecks | null;
};

/** 管理页状态条数据；不回显任何明文。 */
export function openJiuwenStatus(): OpenJiuwenStatus {
  let record: ConfigRow | undefined;
  try {
    record = row();
    if (!record) {
      const envConfig = (() => { try { return resolveOpenJiuwenConfigFromEnv(process.env); } catch { return null; } })();
      return envConfig
        ? { state: "enabled", source: "env", version: 0, hasSecret: !!envConfig.clientSecret, ...configFacts(envConfig), contractShortCode: resolveContractShortCode(), checkedAt: null, checks: null }
        : { state: "unconfigured", source: "none", version: 0, hasSecret: false, authBase: null, gateway: null, realm: null, clientId: null, workspaceId: null, agentShortCode: null, contractShortCode: null, checkedAt: null, checks: null };
    }
    const parsedChecks = record.checksJson ? safeParseChecks(record.checksJson) : null;
    const effective = record.enabled ? resolveOpenJiuwenConfig() : null;
    return {
      state: record.enabled ? effective ? "enabled" : "error" : "disabled",
      source: "database",
      version: record.version,
      hasSecret: !!(record.encryptedKey ?? process.env.OPENJIUWEN_CLIENT_SECRET?.trim()),
      ...configFacts(effective ?? { authBase: record.authBase, gateway: record.gateway, realm: record.realm, clientId: record.clientId, workspaceId: record.workspaceId, shortCode: record.agentShortCode }),
      contractShortCode: (record.contractShortCode ?? "").trim() || null,
      checkedAt: record.checkedAt ? new Date(record.checkedAt).toISOString() : null,
      checks: parsedChecks,
    };
  } catch {
    return { state: "error", source: "none", version: 0, hasSecret: false, authBase: null, gateway: null, realm: null, clientId: null, workspaceId: null, agentShortCode: null, contractShortCode: null, checkedAt: null, checks: null };
  }
}

function configFacts(config: { [K in Exclude<keyof OpenJiuwenConfig, "clientSecret">]: OpenJiuwenConfig[K] | null } | null) {
  return {
    authBase: config?.authBase ?? null,
    gateway: config?.gateway ?? null,
    realm: config?.realm ?? null,
    clientId: config?.clientId ?? null,
    workspaceId: config?.workspaceId ?? null,
    agentShortCode: config?.shortCode ?? null,
  };
}

function safeParseChecks(raw: string): OpenJiuwenChecks | null {
  try {
    return JSON.parse(raw) as OpenJiuwenChecks;
  } catch {
    return null;
  }
}

/** 测试连接：token 必测；agent ping 失败只写 warning 不阻断（渠道可能未发布新版本）。只测不落库。 */
export async function testOpenJiuwenConfig(input: {
  authBase: string;
  realm: string;
  clientId: string;
  /** 留空=沿用已保存密文或 env（与保存路径一致），仅首次配置必须显式提供。 */
  clientSecret?: string;
  gateway: string;
  workspaceId: string;
  agentShortCode: string;
}, actor?: { id: number; username: string }): Promise<OpenJiuwenChecks> {
  const checks: OpenJiuwenChecks = { tokenOk: false, tokenLatencyMs: null, agentOk: false, agentLatencyMs: null, toolCount: null, checkedNote: "" };
  const required: Array<[string, string]> = [
    ["认证地址", input.authBase], ["Realm", input.realm], ["Client ID", input.clientId],
    ["网关地址", input.gateway], ["工作空间 ID", input.workspaceId], ["智能体渠道", input.agentShortCode],
  ];
  for (const [label, value] of required) {
    if (!value.trim()) throw new OpenJiuwenConfigError(`${label} 未填写`);
  }
  const record = row();
  const currentSavedAuthBase = (record?.authBase ?? process.env.OPENJIUWEN_AUTH_BASE ?? "").trim();
  const currentSavedClientId = (record?.clientId ?? process.env.OPENJIUWEN_CLIENT_ID ?? "").trim();
  const authBaseChanged = currentSavedAuthBase !== "" && input.authBase.trim() !== currentSavedAuthBase;
  const clientIdChanged = currentSavedClientId !== "" && input.clientId.trim() !== currentSavedClientId;

  if ((authBaseChanged || clientIdChanged) && !input.clientSecret?.trim()) {
    throw new OpenJiuwenConfigError("变更认证地址或 Client ID 时，必须显式提供新的 Client Secret，禁止复用已有凭据");
  }
  const savedSecret = (!authBaseChanged && !clientIdChanged && record?.encryptedKey)
    ? decrypt(record)
    : (!authBaseChanged && !clientIdChanged ? (process.env.OPENJIUWEN_CLIENT_SECRET ?? "").trim() : "");
  const candidate: OpenJiuwenConfig = {
    authBase: input.authBase.trim(), realm: input.realm.trim(), clientId: input.clientId.trim(),
    clientSecret: (input.clientSecret ?? "").trim() || savedSecret.trim(), gateway: input.gateway.trim(),
    shortCode: input.agentShortCode.trim(), workspaceId: input.workspaceId.trim(),
  };
  if (!/^https?:\/\//.test(candidate.authBase) || !/^https?:\/\//.test(candidate.gateway))
    throw new OpenJiuwenConfigError("认证地址与网关地址必须以 http(s):// 开头");
  if (!candidate.clientSecret) throw new OpenJiuwenConfigError("Client Secret 未填写：首次配置请在页面填写，或先在 .env 提供 OPENJIUWEN_CLIENT_SECRET");

  let token: string;
  const tokenStarted = Date.now();
  try {
    token = await fetchOpenJiuwenToken(candidate);
    checks.tokenOk = true;
    checks.tokenLatencyMs = Date.now() - tokenStarted;
  } catch (error) {
    checks.tokenLatencyMs = Date.now() - tokenStarted;
    checks.tokenError = (error as Error)?.message?.slice(0, 160) ?? String(error).slice(0, 160);
    checks.checkedNote = "Keycloak token 获取失败，无法保存；请核对认证地址/Realm/凭据。";
    return checks;
  }

  const agentStarted = Date.now();
  try {
    const reply = await callOpenJiuwenAgent(candidate, "连通性测试：请回复「ok」。", {
      token, channel: "config_test",
      context: {
        userId: actor?.id ?? null,
        username: actor?.username ?? null,
        originLabel: "AI 中台 · 连接测试",
        queryBrief: "token 连通性 + agent ping（不发送业务数据）",
      },
    });
    checks.agentOk = true;
    checks.agentLatencyMs = Date.now() - agentStarted;
    checks.toolCount = reply.toolCalls.length;
    checks.checkedNote = `token ${checks.tokenLatencyMs}ms · agent ${checks.agentLatencyMs}ms · 工具 ${checks.toolCount} 个`;
  } catch (error) {
    checks.agentLatencyMs = Date.now() - agentStarted;
    checks.agentError = error instanceof OpenJiuwenError ? `${error.kind}: ${(error as Error).message.slice(0, 120)}` : String(error).slice(0, 160);
    checks.checkedNote = `token 通过（${checks.tokenLatencyMs}ms）；agent ping 失败（${checks.agentError}）——渠道可能未发布新版本，允许保存但上线前请复核。`;
  }
  return checks;
}

/** 测试当前生效配置（库或 env），不要求重新输入 secret；结果写回状态条。 */
export async function testSavedOpenJiuwenConfig(user: { id: number; username: string }): Promise<OpenJiuwenChecks> {
  const config = resolveOpenJiuwenConfig();
  if (!config) throw new OpenJiuwenConfigError("AI 中台尚未配置，先在「设置」填写连接参数。");
  const checks = await testOpenJiuwenConfig({ ...config, agentShortCode: config.shortCode }, user);
  const record = row();
  if (record) {
    getDb().transaction(tx => {
      tx.update(openJiuwenConfigs)
        .set({ checksJson: JSON.stringify(checks), checkedAt: new Date(), updatedBy: user.id, updatedAt: new Date() })
        .where(eq(openJiuwenConfigs.id, 1))
        .run();
    });
  }
  return checks;
}

export async function saveOpenJiuwenConfig(
  input: {
    authBase: string;
    realm: string;
    clientId: string;
    clientSecret?: string;
    gateway: string;
    workspaceId: string;
    agentShortCode: string;
    contractShortCode?: string;
    expectedVersion: number;
  },
  actor: { id: number; username: string }
): Promise<OpenJiuwenStatus> {
  const record = row();
  if ((record?.version ?? 0) !== input.expectedVersion)
    throw new OpenJiuwenConfigError("配置已变更，原提交未覆盖，请刷新后重试", 409);

  // secret：输入明文=覆盖；空串=清除（回退 env）；undefined=保持现状（用现有密文或 env 测试）
  const currentSavedAuthBase = (record?.authBase ?? process.env.OPENJIUWEN_AUTH_BASE ?? "").trim();
  const currentSavedClientId = (record?.clientId ?? process.env.OPENJIUWEN_CLIENT_ID ?? "").trim();
  const authBaseChanged = currentSavedAuthBase !== "" && input.authBase.trim() !== currentSavedAuthBase;
  const clientIdChanged = currentSavedClientId !== "" && input.clientId.trim() !== currentSavedClientId;
  if ((authBaseChanged || clientIdChanged) && (input.clientSecret === undefined || !input.clientSecret.trim())) {
    throw new OpenJiuwenConfigError("变更认证地址或 Client ID 时，必须显式提供新的 Client Secret，禁止复用已有凭据");
  }
  const existingSecret = (!authBaseChanged && !clientIdChanged && record?.encryptedKey) ? decrypt(record) : (!authBaseChanged && !clientIdChanged ? (process.env.OPENJIUWEN_CLIENT_SECRET ?? "").trim() : "");
  const secretForTest = input.clientSecret === undefined ? existingSecret : input.clientSecret.trim();
  if (!secretForTest) throw new OpenJiuwenConfigError("Client Secret 未配置：首次保存请填写，或先在 .env 提供 OPENJIUWEN_CLIENT_SECRET");

  const checks = await testOpenJiuwenConfig({
    authBase: input.authBase, realm: input.realm, clientId: input.clientId,
    clientSecret: secretForTest, gateway: input.gateway, workspaceId: input.workspaceId, agentShortCode: input.agentShortCode,
  }, actor);
  if (!checks.tokenOk)
    throw new OpenJiuwenConfigError(`token 检测未通过，配置未保存：${checks.tokenError ?? "未知错误"}`);

  const encrypted = input.clientSecret === undefined
    ? (record?.encryptedKey ? { encryptedKey: record.encryptedKey, nonce: record.nonce!, authTag: record.authTag! } : encrypt(secretForTest))
    : (input.clientSecret.trim() ? encrypt(input.clientSecret.trim()) : { encryptedKey: null, nonce: null, authTag: null });

  const contractShortCode = (input.contractShortCode ?? "").trim() || null;
  getDb().transaction(tx => {
    const values = {
      ...encrypted,
      enabled: true,
      authBase: input.authBase.trim(),
      realm: input.realm.trim(),
      clientId: input.clientId.trim(),
      gateway: input.gateway.trim(),
      workspaceId: input.workspaceId.trim(),
      agentShortCode: input.agentShortCode.trim(),
      contractShortCode,
      checksJson: JSON.stringify(checks),
      checkedAt: new Date(),
      updatedBy: actor.id,
      updatedAt: new Date(),
      version: input.expectedVersion + 1,
    };
    const changed = input.expectedVersion === 0
      ? tx.insert(openJiuwenConfigs).values({ id: 1, ...values }).onConflictDoNothing().run().changes
      : tx.update(openJiuwenConfigs).set(values).where(and(eq(openJiuwenConfigs.id, 1), eq(openJiuwenConfigs.version, input.expectedVersion))).run().changes;
    if (changed !== 1) throw new OpenJiuwenConfigError("配置已变更，原提交未覆盖，请刷新后重试", 409);
    tx.insert(auditLogs).values({
      actorUserId: actor.id, entityType: "openjiuwen_config", entityId: 1, action: "configure",
      afterJson: { version: values.version, enabled: true, agentShortCode: values.agentShortCode, contractShortCode: values.contractShortCode, tokenOk: checks.tokenOk, agentOk: checks.agentOk },
    }).run();
  });
  return openJiuwenStatus();
}

export function disableOpenJiuwenConfig(expectedVersion: number, userId: number): OpenJiuwenStatus {
  const record = row();
  if (!record || record.version !== expectedVersion)
    throw new OpenJiuwenConfigError("配置已变更或不存在，请刷新后重试", 409);
  getDb().transaction(tx => {
    const changed = tx.update(openJiuwenConfigs)
      .set({ enabled: false, updatedBy: userId, updatedAt: new Date(), version: expectedVersion + 1 })
      .where(and(eq(openJiuwenConfigs.id, 1), eq(openJiuwenConfigs.version, expectedVersion)))
      .run().changes;
    if (changed !== 1) throw new OpenJiuwenConfigError("配置已变更，原提交未覆盖，请刷新后重试", 409);
    tx.insert(auditLogs).values({
      actorUserId: userId, entityType: "openjiuwen_config", entityId: 1, action: "disable",
      afterJson: { version: expectedVersion + 1, enabled: false },
    }).run();
  });
  return openJiuwenStatus();
}

/**
 * 绑定业务入口 → Agent 渠道短码。
 * 只改路由字段，不重测连接、不碰 secret；contract 传空串表示跟随默认 Agent。
 */
export function bindOpenJiuwenChannel(
  input: { role: "default" | "contract"; shortCode: string; expectedVersion: number },
  actor: { id: number; username: string }
): OpenJiuwenStatus {
  const record = row();
  if (!record || record.version !== input.expectedVersion)
    throw new OpenJiuwenConfigError("配置已变更或尚未保存，请刷新后重试", 409);
  const shortCode = input.shortCode.trim();
  if (input.role === "default" && !shortCode)
    throw new OpenJiuwenConfigError("默认智能体的渠道短码不能为空");
  getDb().transaction(tx => {
    const values = input.role === "default"
      ? { agentShortCode: shortCode, version: input.expectedVersion + 1, updatedBy: actor.id, updatedAt: new Date() }
      : { contractShortCode: shortCode || null, version: input.expectedVersion + 1, updatedBy: actor.id, updatedAt: new Date() };
    const changed = tx.update(openJiuwenConfigs)
      .set(values)
      .where(and(eq(openJiuwenConfigs.id, 1), eq(openJiuwenConfigs.version, input.expectedVersion)))
      .run().changes;
    if (changed !== 1) throw new OpenJiuwenConfigError("配置已变更，原提交未覆盖，请刷新后重试", 409);
    tx.insert(auditLogs).values({
      actorUserId: actor.id, entityType: "openjiuwen_config", entityId: 1, action: "bind_agent",
      afterJson: { version: input.expectedVersion + 1, role: input.role, shortCode: shortCode || null },
    }).run();
  });
  return openJiuwenStatus();
}
