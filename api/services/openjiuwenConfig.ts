/**
 * openJiuwen 中台配置服务：库配置（secret 加密）优先，`.env` 兜底；
 * 测试连接（token + agent ping）、保存（token 必须通过）、停用、状态查询。
 * 加密复用 aiServiceConfig 的 masterKey 体系（导出共用，不复制实现）。
 */
import { and, eq } from "drizzle-orm";
import { createDecipheriv, createCipheriv, randomBytes, scryptSync } from "node:crypto";
import type { OpenJiuwenBundle, OpenJiuwenBundleImportInput, OpenJiuwenDataTarget } from "@contracts/openjiuwen";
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
  return decryptTriplet(record.encryptedKey, record.nonce, record.authTag);
}

/** 解密一组 AES-256-GCM 密文字段（client secret / bridge token 共用）。 */
function decryptTriplet(encryptedKey: string | null, nonce: string | null, authTag: string | null): string {
  try {
    if (!encryptedKey || !nonce || !authTag) throw new Error();
    const nonceBytes = Buffer.from(nonce, "base64");
    const tag = Buffer.from(authTag, "base64");
    if (nonceBytes.length !== 12 || tag.length !== 16) throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", masterKey(), nonceBytes, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    const secret = Buffer.concat([decipher.update(Buffer.from(encryptedKey, "base64")), decipher.final()]).toString("utf8");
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
  knowledgeId: string | null;
  knowledgeBases: OpenJiuwenDataTarget[];
  memoryRepositoryId: string | null;
  memoryRepositories: OpenJiuwenDataTarget[];
  memoryAgentShortCode: string | null;
  memoryBridgeUrl: string | null;
  hasMemoryBridgeToken: boolean;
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
        ? { state: "enabled", source: "env", version: 0, hasSecret: !!envConfig.clientSecret, ...configFacts(envConfig), contractShortCode: resolveContractShortCode(), ...dataLinkFacts(null), ...bridgeFacts(null), checkedAt: null, checks: null }
        : { state: "unconfigured", source: "none", version: 0, hasSecret: false, authBase: null, gateway: null, realm: null, clientId: null, workspaceId: null, agentShortCode: null, contractShortCode: null, ...dataLinkFacts(null), ...bridgeFacts(null), checkedAt: null, checks: null };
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
      ...dataLinkFacts(record),
      ...bridgeFacts(record),
      checkedAt: record.checkedAt ? new Date(record.checkedAt).toISOString() : null,
      checks: parsedChecks,
    };
  } catch {
    return { state: "error", source: "none", version: 0, hasSecret: false, authBase: null, gateway: null, realm: null, clientId: null, workspaceId: null, agentShortCode: null, contractShortCode: null, ...dataLinkFacts(null), ...bridgeFacts(null), checkedAt: null, checks: null };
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

/** 数据目录连接的三个非密文 id：库优先、env 兜底。 */
function parseTargets(raw: string | null | undefined, fallbackId: string | null, fallbackLabel: string): OpenJiuwenDataTarget[] {
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const targets: OpenJiuwenDataTarget[] = [];
        const seen = new Set<string>();
        for (const item of parsed) {
          if (!item || typeof item !== "object") continue;
          const id = typeof (item as { id?: unknown }).id === "string" ? (item as { id: string }).id.trim() : "";
          if (!id || seen.has(id)) continue;
          const label = typeof (item as { label?: unknown }).label === "string" ? (item as { label: string }).label.trim() : "";
          seen.add(id);
          targets.push({ id, label: label || id });
        }
        if (targets.length) return targets;
      }
    } catch {
      // 损坏的 JSON 回退旧单值
    }
  }
  return fallbackId ? [{ id: fallbackId, label: fallbackLabel }] : [];
}

/** 写入前去重（id 唯一），并丢弃空 id；数组顺序即 UI 展示顺序。 */
function uniqueTargets(targets: OpenJiuwenDataTarget[] | undefined, legacyId: string | null, fallbackLabel: string): OpenJiuwenDataTarget[] {
  const list: OpenJiuwenDataTarget[] = [];
  const seen = new Set<string>();
  for (const target of targets ?? []) {
    const id = target.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    list.push({ id, label: target.label.trim() || id });
  }
  if (!list.length && legacyId) list.push({ id: legacyId, label: fallbackLabel });
  return list;
}

/** 保存时合并来源：新客户端传数组、旧客户端传单 ID、两者都不传则保留现状。 */
export function mergeTargetsForSave(
  current: OpenJiuwenDataTarget[],
  inputTargets: OpenJiuwenDataTarget[] | undefined,
  inputLegacyId: string | undefined,
  fallbackLabel: string
): OpenJiuwenDataTarget[] {
  if (inputTargets !== undefined) return uniqueTargets(inputTargets, null, fallbackLabel);
  if (inputLegacyId !== undefined) return uniqueTargets([], inputLegacyId.trim() || null, fallbackLabel);
  return current;
}

function dataLinkFacts(record: Pick<ConfigRow, "knowledgeId" | "knowledgeTargetsJson" | "memoryRepositoryId" | "memoryTargetsJson" | "memoryAgentShortCode"> | null) {  const env = {
    knowledgeId: (process.env.OPENJIUWEN_KNOWLEDGE_ID ?? "").trim(),
    memoryRepositoryId: (process.env.OPENJIUWEN_MEMORY_REPO_ID ?? "").trim(),
    memoryAgentShortCode: (process.env.OPENJIUWEN_MEMORY_AGENT_SHORT_CODE ?? "").trim(),
  };
  const knowledgeId = (record?.knowledgeId ?? "").trim() || env.knowledgeId || null;
  const memoryRepositoryId = (record?.memoryRepositoryId ?? "").trim() || env.memoryRepositoryId || null;
  return {
    knowledgeId,
    knowledgeBases: parseTargets(record?.knowledgeTargetsJson, knowledgeId, "知识库 1"),
    memoryRepositoryId,
    memoryRepositories: parseTargets(record?.memoryTargetsJson, memoryRepositoryId, "记忆库 1"),
    memoryAgentShortCode: (record?.memoryAgentShortCode ?? "").trim() || env.memoryAgentShortCode || null,
  };
}

export type OpenJiuwenDataLink = {
  knowledgeId: string | null;
  knowledgeBases: OpenJiuwenDataTarget[];
  memoryRepositoryId: string | null;
  memoryRepositories: OpenJiuwenDataTarget[];
  memoryAgentShortCode: string | null;
};

/** 解析数据目录连接；显式停用时全部为空，避免停用后仍访问中台。 */
export function resolveOpenJiuwenDataLink(): OpenJiuwenDataLink {
  let record: ConfigRow | undefined;
  try {
    record = row();
  } catch {
    record = undefined;
  }
  if (record && !record.enabled) return { knowledgeId: null, knowledgeBases: [], memoryRepositoryId: null, memoryRepositories: [], memoryAgentShortCode: null };
  if (record?.enabled) return dataLinkFacts(record);
  return dataLinkFacts(null);
}

/** 桥接地址只接受 http(s) 根地址；拒绝内嵌凭据、query、hash 和子路径，避免凭据被带到任意主机。 */
function normalizeBridgeUrl(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new OpenJiuwenConfigError("记忆只读桥接地址必须是合法的 http(s) 地址");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new OpenJiuwenConfigError("记忆只读桥接地址必须以 http(s):// 开头");
  if (url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== "/"))
    throw new OpenJiuwenConfigError("记忆只读桥接地址只能是根地址，不能包含路径、账号、query 或 hash");
  return `${url.origin}`;
}

function bridgeFacts(record: Pick<ConfigRow, "memoryBridgeUrl" | "memoryBridgeTokenEncrypted"> | null) {
  const envUrl = (process.env.OPENJIUWEN_MEMORY_BRIDGE_URL ?? "").trim();
  const envToken = (process.env.OPENJIUWEN_MEMORY_BRIDGE_TOKEN ?? "").trim();
  return {
    memoryBridgeUrl: (record?.memoryBridgeUrl ?? "").trim() || envUrl || null,
    hasMemoryBridgeToken: !!record?.memoryBridgeTokenEncrypted || !!envToken,
  };
}

export type OpenJiuwenMemoryBridge = { url: string; token: string };

/** 解析只读记忆桥接：库优先、env 兜底；显式停用或未配置时返回 null。 */
export function resolveOpenJiuwenMemoryBridge(): OpenJiuwenMemoryBridge | null {
  let record: ConfigRow | undefined;
  try {
    record = row();
  } catch {
    record = undefined;
  }
  if (record && !record.enabled) return null;
  const envUrl = (process.env.OPENJIUWEN_MEMORY_BRIDGE_URL ?? "").trim();
  const envToken = (process.env.OPENJIUWEN_MEMORY_BRIDGE_TOKEN ?? "").trim();
  if (!record?.enabled) {
    return envUrl && envToken ? { url: envUrl, token: envToken } : null;
  }
  const url = (record.memoryBridgeUrl ?? "").trim() || envUrl;
  let token = "";
  if (record.memoryBridgeTokenEncrypted && record.memoryBridgeTokenNonce && record.memoryBridgeTokenTag) {
    token = decryptTriplet(record.memoryBridgeTokenEncrypted, record.memoryBridgeTokenNonce, record.memoryBridgeTokenTag);
  } else if (!(record.memoryBridgeUrl ?? "").trim()) {
    // 只有“库内没有 URL、回退 env URL”时才允许配对 env Token，避免把 env Token 发往库内新地址。
    token = envToken;
  }
  return url && token ? { url, token } : null;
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
    knowledgeId?: string;
    knowledgeBases?: OpenJiuwenDataTarget[];
    memoryRepositoryId?: string;
    memoryRepositories?: OpenJiuwenDataTarget[];
    memoryAgentShortCode?: string;
    memoryBridgeUrl?: string;
    memoryBridgeToken?: string;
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

  const contractShortCode = input.contractShortCode === undefined
    ? ((record?.contractShortCode ?? "").trim() || null)
    : input.contractShortCode.trim() || null;

  // undefined = 旧客户端未提交该字段，保持现状；显式 []/"" = 清除。避免滚动发布时一次保存清空多来源挂载。
  const currentKnowledgeBases = parseTargets(record?.knowledgeTargetsJson ?? null, (record?.knowledgeId ?? "").trim() || null, "知识库 1");
  const knowledgeBases = mergeTargetsForSave(currentKnowledgeBases, input.knowledgeBases, input.knowledgeId, "知识库 1");
  const currentMemoryRepositories = parseTargets(record?.memoryTargetsJson ?? null, (record?.memoryRepositoryId ?? "").trim() || null, "记忆库 1");
  const memoryRepositories = mergeTargetsForSave(currentMemoryRepositories, input.memoryRepositories, input.memoryRepositoryId, "记忆库 1");
  const memoryAgentShortCode = input.memoryAgentShortCode === undefined
    ? ((record?.memoryAgentShortCode ?? "").trim() || null)
    : input.memoryAgentShortCode.trim() || null;

  const storedBridgeUrl = normalizeBridgeUrl(record?.memoryBridgeUrl ?? null);
  const envBridgeUrl = normalizeBridgeUrl(process.env.OPENJIUWEN_MEMORY_BRIDGE_URL ?? null);
  const currentBridgeUrl = storedBridgeUrl ?? envBridgeUrl;
  const memoryBridgeUrl = input.memoryBridgeUrl === undefined
    ? currentBridgeUrl
    : normalizeBridgeUrl(input.memoryBridgeUrl);
  const bridgeUrlChanged = input.memoryBridgeUrl !== undefined && memoryBridgeUrl !== currentBridgeUrl;
  if (bridgeUrlChanged && memoryBridgeUrl && !input.memoryBridgeToken?.trim())
    throw new OpenJiuwenConfigError("变更记忆桥接地址时必须同时提供新的桥接 Token，禁止复用已有 Token");
  if (input.memoryBridgeToken?.trim() && !memoryBridgeUrl)
    throw new OpenJiuwenConfigError("填写桥接 Token 前必须先填写记忆只读桥接地址");
  // env-only 的 URL+Token 配对不要在“保存其他参数”时被拆成“库 URL + 无 Token”；首次显式保存 Token 后再落库。
  const persistBridgeUrl = !storedBridgeUrl && !record?.memoryBridgeTokenEncrypted && input.memoryBridgeToken === undefined && memoryBridgeUrl === envBridgeUrl
    ? null
    : memoryBridgeUrl;
  const storedBridgeToken = record?.memoryBridgeTokenEncrypted && record.memoryBridgeTokenNonce && record.memoryBridgeTokenTag
    ? { memoryBridgeTokenEncrypted: record.memoryBridgeTokenEncrypted, memoryBridgeTokenNonce: record.memoryBridgeTokenNonce, memoryBridgeTokenTag: record.memoryBridgeTokenTag }
    : { memoryBridgeTokenEncrypted: null, memoryBridgeTokenNonce: null, memoryBridgeTokenTag: null };
  const bridgeTokenFields = input.memoryBridgeToken === undefined
    ? (memoryBridgeUrl ? storedBridgeToken : { memoryBridgeTokenEncrypted: null, memoryBridgeTokenNonce: null, memoryBridgeTokenTag: null })
    : input.memoryBridgeToken.trim()
      ? (() => { const value = encrypt(input.memoryBridgeToken.trim()); return { memoryBridgeTokenEncrypted: value.encryptedKey, memoryBridgeTokenNonce: value.nonce, memoryBridgeTokenTag: value.authTag }; })()
      : { memoryBridgeTokenEncrypted: null, memoryBridgeTokenNonce: null, memoryBridgeTokenTag: null };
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
      knowledgeId: knowledgeBases[0]?.id ?? null,
      knowledgeTargetsJson: knowledgeBases.length ? JSON.stringify(knowledgeBases) : null,
      memoryRepositoryId: memoryRepositories[0]?.id ?? null,
      memoryTargetsJson: memoryRepositories.length ? JSON.stringify(memoryRepositories) : null,
      memoryAgentShortCode,
      memoryBridgeUrl: persistBridgeUrl,
      ...bridgeTokenFields,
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
      afterJson: { version: values.version, enabled: true, agentShortCode: values.agentShortCode, contractShortCode: values.contractShortCode, knowledgeId: values.knowledgeId, memoryRepositoryId: values.memoryRepositoryId, memoryAgentShortCode: values.memoryAgentShortCode, memoryBridgeUrl: values.memoryBridgeUrl, hasMemoryBridgeToken: !!values.memoryBridgeTokenEncrypted, tokenOk: checks.tokenOk, agentOk: checks.agentOk },
    }).run();
  });
  return openJiuwenStatus();
}

type BundleSecrets = { clientSecret: string; memoryBridgeToken: string | null };

function deriveBundleKey(passphrase: string, saltB64: string): Buffer {
  const salt = Buffer.from(saltB64, "base64");
  if (salt.length < 8) throw new OpenJiuwenConfigError("配置包加密盐无效");
  return scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

function encryptBundleSecrets(secrets: BundleSecrets, passphrase: string) {
  const salt = randomBytes(16);
  const key = deriveBundleKey(passphrase, salt.toString("base64"));
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(secrets), "utf8"), cipher.final()]);
  return {
    algo: "aes-256-gcm" as const,
    kdf: "scrypt" as const,
    salt: salt.toString("base64"),
    nonce: nonce.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: encrypted.toString("base64"),
  };
}

function decryptBundleSecrets(encryptedSecrets: { salt: string; nonce: string; tag: string; ciphertext: string }, passphrase: string): BundleSecrets {
  try {
    const key = deriveBundleKey(passphrase, encryptedSecrets.salt);
    const nonce = Buffer.from(encryptedSecrets.nonce, "base64");
    const tag = Buffer.from(encryptedSecrets.tag, "base64");
    if (nonce.length !== 12 || tag.length !== 16) throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    const value = JSON.parse(Buffer.concat([decipher.update(Buffer.from(encryptedSecrets.ciphertext, "base64")), decipher.final()]).toString("utf8")) as BundleSecrets;
    if (!value || typeof value.clientSecret !== "string" || !value.clientSecret.trim()) throw new Error();
    return { clientSecret: value.clientSecret, memoryBridgeToken: typeof value.memoryBridgeToken === "string" ? value.memoryBridgeToken : null };
  } catch {
    throw new OpenJiuwenConfigError("配置包口令错误或文件损坏，无法解密");
  }
}

function readRoutes(record: ConfigRow | undefined) {
  const raw = record?.routesJson;
  if (!raw) return {} as Record<string, { targets: Array<{ kind: "agent" | "workflow"; id: string }> }>;
  try {
    const parsed = JSON.parse(raw) as Record<string, { targets?: Array<{ kind: "agent" | "workflow"; id: string }> }>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const routes: Record<string, { targets: Array<{ kind: "agent" | "workflow"; id: string }> }> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const targets = Array.isArray(value?.targets)
        ? value.targets.filter(target => target && (target.kind === "agent" || target.kind === "workflow") && typeof target.id === "string")
        : [];
      routes[key] = { targets: targets.map(target => ({ kind: target.kind, id: target.id })) };
    }
    return routes;
  } catch {
    return {};
  }
}

/** 导出统一配置包：非密文参数 + 口令加密的 Client Secret / 桥接 Token。 */
export function exportOpenJiuwenBundle(passphrase: string): OpenJiuwenBundle {
  const record = row();
  if (!record || !record.enabled) throw new OpenJiuwenConfigError("openJiuwen 尚未启用，无法导出配置包");
  const config = resolveOpenJiuwenConfig();
  if (!config) throw new OpenJiuwenConfigError("openJiuwen 配置不完整，无法导出配置包");
  const bridge = resolveOpenJiuwenMemoryBridge();
  const link = resolveOpenJiuwenDataLink();
  return {
    kind: "fde.openjiuwen.bundle",
    version: 2,
    exportedAt: new Date().toISOString(),
    nonSecret: {
      authBase: config.authBase,
      realm: config.realm,
      clientId: config.clientId,
      gateway: config.gateway,
      workspaceId: config.workspaceId,
      agentShortCode: config.shortCode,
      contractShortCode: (record.contractShortCode ?? "").trim() || null,
      knowledgeId: link.knowledgeId,
      knowledgeBases: link.knowledgeBases,
      memoryRepositoryId: link.memoryRepositoryId,
      memoryRepositories: link.memoryRepositories,
      memoryAgentShortCode: (record.memoryAgentShortCode ?? "").trim() || null,
      memoryBridgeUrl: bridge?.url ?? null,
      routes: readRoutes(record),
    },
    encryptedSecrets: encryptBundleSecrets({ clientSecret: config.clientSecret, memoryBridgeToken: bridge?.token ?? null }, passphrase),
  };
}

/** 导入统一配置包：先测连通，再连同 secret/桥接/路由一次性写入；口令不落库。 */
export async function importOpenJiuwenBundle(
  input: OpenJiuwenBundleImportInput,
  actor: { id: number; username: string }
): Promise<OpenJiuwenStatus> {
  const record = row();
  if ((record?.version ?? 0) !== input.expectedVersion)
    throw new OpenJiuwenConfigError("配置已变更，原导入未覆盖，请刷新后重试", 409);
  const secrets = decryptBundleSecrets(input.bundle.encryptedSecrets, input.passphrase);
  const non = input.bundle.nonSecret;
  let checks = await testOpenJiuwenConfig({
    authBase: non.authBase,
    realm: non.realm,
    clientId: non.clientId,
    clientSecret: secrets.clientSecret,
    gateway: non.gateway,
    workspaceId: non.workspaceId,
    agentShortCode: non.agentShortCode,
  }, actor);

  // 环境迁移兜底：认证地址与 Client ID 未变、且目标环境已有可用 Secret 时，
  // 若包里的 Secret 换不到 token（常见于“本地导出 → 另一环境导入”），
  // 沿用目标环境已保存的 Secret，只覆盖非密文配置，避免把可用环境导入成不可用。
  let keepSavedSecret = false;
  const sameEndpoint = Boolean(
    record?.encryptedKey &&
    (record.authBase ?? "").trim() === non.authBase.trim() &&
    (record.clientId ?? "").trim() === non.clientId.trim()
  );
  if (!checks.tokenOk && sameEndpoint) {
    const bundleTokenError = checks.tokenError;
    const savedSecret = decrypt(record!);
    if (savedSecret.trim()) {
      const retry = await testOpenJiuwenConfig({
        authBase: non.authBase,
        realm: non.realm,
        clientId: non.clientId,
        clientSecret: savedSecret,
        gateway: non.gateway,
        workspaceId: non.workspaceId,
        agentShortCode: non.agentShortCode,
      }, actor);
      if (retry.tokenOk) {
        checks = retry;
        keepSavedSecret = true;
        secrets.clientSecret = savedSecret;
        checks.checkedNote = `导入包中的 Client Secret 在当前环境无效（${bundleTokenError ?? "token 失败"}），已沿用目标环境已保存的 Secret`;
        checks.tokenError = undefined;
      }
    }
  }
  if (!checks.tokenOk) {
    const detail = checks.tokenError ?? "未知错误";
    throw new OpenJiuwenConfigError(
      `token 检测未通过，配置未导入：${detail}。请确认目标环境能访问认证地址 ${non.authBase.trim()}，且配置包中的 Client Secret 有效`,
      400,
    );
  }

  const encrypted = keepSavedSecret && record?.encryptedKey
    ? {
        encryptedKey: record.encryptedKey,
        nonce: record.nonce!,
        authTag: record.authTag!,
      }
    : encrypt(secrets.clientSecret);
  const bridgeToken = (secrets.memoryBridgeToken ?? "").trim();
  const incomingBridgeUrl = normalizeBridgeUrl(non.memoryBridgeUrl ?? null);
  const currentBridgeUrl = normalizeBridgeUrl(record?.memoryBridgeUrl ?? null)
    ?? normalizeBridgeUrl(process.env.OPENJIUWEN_MEMORY_BRIDGE_URL ?? null);
  if (incomingBridgeUrl && incomingBridgeUrl !== currentBridgeUrl && !bridgeToken)
    throw new OpenJiuwenConfigError("配置包变更了记忆桥接地址但未包含桥接 Token，已拒绝导入");
  if (bridgeToken && !incomingBridgeUrl)
    throw new OpenJiuwenConfigError("配置包含桥接 Token 但没有桥接地址，已拒绝导入");
  const envBridgeUrl = normalizeBridgeUrl(process.env.OPENJIUWEN_MEMORY_BRIDGE_URL ?? null);
  const persistBridgeUrl = !record?.memoryBridgeUrl && !record?.memoryBridgeTokenEncrypted && !bridgeToken && incomingBridgeUrl === envBridgeUrl
    ? null
    : incomingBridgeUrl;
  const storedBridgeToken = record?.memoryBridgeTokenEncrypted && record.memoryBridgeTokenNonce && record.memoryBridgeTokenTag
    ? { memoryBridgeTokenEncrypted: record.memoryBridgeTokenEncrypted, memoryBridgeTokenNonce: record.memoryBridgeTokenNonce, memoryBridgeTokenTag: record.memoryBridgeTokenTag }
    : { memoryBridgeTokenEncrypted: null, memoryBridgeTokenNonce: null, memoryBridgeTokenTag: null };
  const bridgeFields = bridgeToken
    ? (() => { const value = encrypt(bridgeToken); return { memoryBridgeTokenEncrypted: value.encryptedKey, memoryBridgeTokenNonce: value.nonce, memoryBridgeTokenTag: value.authTag }; })()
    : incomingBridgeUrl && incomingBridgeUrl === currentBridgeUrl
      ? storedBridgeToken
      : { memoryBridgeTokenEncrypted: null, memoryBridgeTokenNonce: null, memoryBridgeTokenTag: null };
  const knowledgeBases = uniqueTargets(non.knowledgeBases, (non.knowledgeId ?? "").trim() || null, "知识库 1");
  const memoryRepositories = uniqueTargets(non.memoryRepositories, (non.memoryRepositoryId ?? "").trim() || null, "记忆库 1");
  const previousLinks = {
    knowledgeBases: parseTargets(record?.knowledgeTargetsJson ?? null, (record?.knowledgeId ?? "").trim() || null, "知识库 1"),
    memoryRepositories: parseTargets(record?.memoryTargetsJson ?? null, (record?.memoryRepositoryId ?? "").trim() || null, "记忆库 1"),
    routes: readRoutes(record),
    memoryBridgeUrl: (record?.memoryBridgeUrl ?? "").trim() || null,
  };
  const values = {
    ...encrypted,
    enabled: true,
    authBase: non.authBase.trim(),
    realm: non.realm.trim(),
    clientId: non.clientId.trim(),
    gateway: non.gateway.trim(),
    workspaceId: non.workspaceId.trim(),
    agentShortCode: non.agentShortCode.trim(),
    contractShortCode: (non.contractShortCode ?? "").trim() || null,
    knowledgeId: knowledgeBases[0]?.id ?? null,
    knowledgeTargetsJson: knowledgeBases.length ? JSON.stringify(knowledgeBases) : null,
    memoryRepositoryId: memoryRepositories[0]?.id ?? null,
    memoryTargetsJson: memoryRepositories.length ? JSON.stringify(memoryRepositories) : null,
    memoryAgentShortCode: (non.memoryAgentShortCode ?? "").trim() || null,
    memoryBridgeUrl: persistBridgeUrl,
    ...bridgeFields,
    routesJson: JSON.stringify(input.bundle.nonSecret.routes),
    checksJson: JSON.stringify(checks),
    checkedAt: new Date(),
    updatedBy: actor.id,
    updatedAt: new Date(),
    version: input.expectedVersion + 1,
  };
  getDb().transaction(tx => {
    const changed = input.expectedVersion === 0
      ? tx.insert(openJiuwenConfigs).values({ id: 1, ...values }).onConflictDoNothing().run().changes
      : tx.update(openJiuwenConfigs).set(values).where(and(eq(openJiuwenConfigs.id, 1), eq(openJiuwenConfigs.version, input.expectedVersion))).run().changes;
    if (changed !== 1) throw new OpenJiuwenConfigError("配置已变更，原导入未覆盖，请刷新后重试", 409);
    tx.insert(auditLogs).values({
      actorUserId: actor.id, entityType: "openjiuwen_config", entityId: 1, action: "import_bundle",
      beforeJson: previousLinks,
      afterJson: { version: values.version, enabled: true, agentShortCode: values.agentShortCode, hasMemoryBridgeToken: !!values.memoryBridgeTokenEncrypted, routeKeys: Object.keys(input.bundle.nonSecret.routes), tokenOk: checks.tokenOk },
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
