import { TRPCError } from "@trpc/server";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { aiServiceConfigs, auditLogs, users } from "@db/schema";
import type {
  AiChainStep,
  AiChecks,
  AiEndpointChecks,
  AiEndpointView,
  AiStatus,
  CapabilityCheck,
} from "@contracts/aiService";
import { aiModelEndpoints, migrateAiEndpointSchema } from "@db/ai-endpoint-schema";
import { getDb, getSqliteClient } from "../queries/connection";
import { AiServiceError } from "./aiResources";
import {
  aiTimeout,
  providerCall,
  providerJson,
  thinkingParams,
  type AiSnapshot,
} from "./aiProvider";

/** 一条连接的提交形状（与 contracts 的 aiEndpointInputSchema 对齐）。 */
type EndpointInput = {
  id?: number;
  label: string;
  baseUrl: string;
  apiKey?: string;
  model?: string;
  fallbackModel?: string;
  enabled: boolean;
};
/** 连接行里的密文三元组永远非空：缺 Key 的连接根本不允许保存。 */
type EndpointCipher = { encryptedKey: string; nonce: string; authTag: string };

function row() {
  try {
    return getDb()
      .select()
      .from(aiServiceConfigs)
      .where(eq(aiServiceConfigs.id, 1))
      .get();
  } catch {
    throw new AiServiceError(
      "config",
      "AI配置读取异常，请联系管理员检查迁移与数据库"
    );
  }
}
function masterKey() {
  const value = process.env.AI_CONFIG_ENCRYPTION_KEY || "";
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== 32 || bytes.toString("base64") !== value)
    throw new AiServiceError("config", "AI配置加密主密钥未就绪，请联系管理员");
  return bytes;
}
function encrypt(apiKey: string) {
  const nonce = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", masterKey(), nonce);
  const encrypted = Buffer.concat([
    cipher.update(apiKey, "utf8"),
    cipher.final(),
  ]);
  return {
    encryptedKey: encrypted.toString("base64"),
    nonce: nonce.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
  };
}
/** 密文三元组：单例配置与每条连接行共用同一字段形状。 */
type Cipher = {
  encryptedKey: string | null;
  nonce: string | null;
  authTag: string | null;
};
function decrypt(record: Cipher) {
  try {
    if (!record.encryptedKey || !record.nonce || !record.authTag) throw Error();
    const nonce = Buffer.from(record.nonce, "base64"),
      tag = Buffer.from(record.authTag, "base64");
    if (nonce.length !== 12 || tag.length !== 16) throw Error();
    const decipher = createDecipheriv("aes-256-gcm", masterKey(), nonce, {
      authTagLength: 16,
    });
    decipher.setAuthTag(tag);
    const apiKey = Buffer.concat([
      decipher.update(Buffer.from(record.encryptedKey, "base64")),
      decipher.final(),
    ]).toString("utf8");
    if (!apiKey.trim()) throw Error();
    return apiKey;
  } catch {
    throw new AiServiceError(
      "config",
      "AI配置无法解密，请联系管理员修复，未回退旧密钥"
    );
  }
}
export function aiDefaults() {
  // 环境兜底开关：LLM_THINKING=0/false/off/disabled 时关闭深度思考，其余默认开启。
  const raw = (process.env.LLM_THINKING || "").trim().toLowerCase();
  return {
    baseUrl: (process.env.LLM_BASE_URL || "https://token.sensetime.com/api").replace(
      /\/$/,
      ""
    ),
    model: process.env.LLM_MODEL || "qwen3.8-27b",
    audioModel: process.env.ASR_MODEL || "seed-asr-2.0",
    thinkingEnabled: !["0", "false", "off", "disabled"].includes(raw),
  };
}
// Saved overrides win over env defaults; blank clears the override.
function mergeOverrides(
  record:
    | {
        baseUrl: string | null;
        model: string | null;
        thinkingEnabled?: boolean | null;
      }
    | undefined
) {
  const defaults = aiDefaults();
  return {
    baseUrl: record?.baseUrl?.trim() || defaults.baseUrl,
    model: record?.model?.trim() || defaults.model,
    audioModel: defaults.audioModel,
    thinkingEnabled: record?.thinkingEnabled ?? defaults.thinkingEnabled,
  };
}
/** 调用时会依次尝试的「连接 × 模型」组合；第一项即首选连接的首选模型。 */
function chainEntries(): { snapshot: AiSnapshot; step: AiChainStep }[] {
  const record = row();
  if (record && !record.enabled)
    throw new AiServiceError("disabled", "团队AI已停用，请联系管理员");
  const rows = endpointRows();
  const entries: { snapshot: AiSnapshot; step: AiChainStep }[] = [];
  for (const endpoint of rows) {
    if (!endpoint.enabled) continue;
    const snapshot = endpointSnapshot(endpoint, record);
    entries.push({
      snapshot,
      step: { endpointId: endpoint.id, label: endpoint.label, model: snapshot.model, role: "primary" },
    });
    const fallback = endpoint.fallbackModel?.trim();
    // 兜底模型与首选相同就跳过：同连接同模型的第二次调用只会白等一轮。
    if (fallback && fallback !== snapshot.model)
      entries.push({
        snapshot: { ...snapshot, model: fallback },
        step: { endpointId: endpoint.id, label: endpoint.label, model: fallback, role: "fallback" },
      });
  }
  if (rows.length > 0) {
    // 有连接行就不再回退到单例/env：全部停用属于明确的配置缺失，不能偷偷用旧 Key。
    if (!entries.length)
      throw new AiServiceError("config", "没有启用的模型连接，请联系管理员");
    return entries;
  }
  // 兼容旧单连接：库里的单例配置优先，其次 .env。
  const apiKey = record ? decrypt(record) : process.env.LLM_API_KEY?.trim();
  if (!apiKey)
    throw new AiServiceError("config", "AI服务尚未配置，请联系管理员");
  const snapshot: AiSnapshot = {
    ...mergeOverrides(record),
    apiKey,
    version: record?.version ?? 0,
  };
  return [{
    snapshot,
    step: { endpointId: null, label: record ? "首选连接" : "环境变量", model: snapshot.model, role: "primary" },
  }];
}
export function resolveAiChain(): AiSnapshot[] {
  return chainEntries().map(entry => entry.snapshot);
}
export function resolveAiConfig(): AiSnapshot {
  return resolveAiChain()[0];
}
export function aiServiceStatus(): AiStatus {
  try {
    const record = row();
    if (record && !record.enabled)
      return { state: "disabled", version: record.version };
    const rows = endpointRows();
    // 旧单连接语义保持不变：有库记录（含 Key）或环境变量 Key 就算已配置。
    if (!rows.length && !record && !process.env.LLM_API_KEY?.trim())
      return { state: "unconfigured", version: 0 };
    if (rows.length && !rows.some(endpoint => endpoint.enabled))
      return { state: "unconfigured", version: record?.version ?? 0 };
    resolveAiConfig();
    return { state: "configured", version: record?.version ?? 0 };
  } catch {
    return { state: "error", version: 0 };
  }
}
export function aiAdminSettings() {
  const record = row();
  return {
    // Effective values (override or default) for display; raw override below.
    ...mergeOverrides(record),
    ...aiServiceStatus(),
    version: record?.version ?? 0,
    hasKey: !!(record ? record.encryptedKey : process.env.LLM_API_KEY?.trim()),
    savedBaseUrl: record?.baseUrl ?? null,
    savedModel: record?.model ?? null,
    checks: record?.checksJson ?? null,
    checkedAt: record?.checkedAt?.toISOString() ?? null,
    endpoints: endpointViews(),
    chain: chainSteps(),
  };
}
export function aiWorkPaused() {
  // Keep deterministic existing worker fixtures independent of provider settings.
  return process.env.NODE_ENV === "test" && process.env.LLM_MOCK === "1"
    ? false
    : aiServiceStatus().state !== "configured";
}
function draft(input: {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  thinkingEnabled?: boolean;
  expectedVersion: number;
}): AiSnapshot {
  const record = row();
  if ((record?.version ?? 0) !== input.expectedVersion)
    throw new AiServiceError(
      "conflict",
      "配置已被其他管理员修改，请刷新后重试",
      409
    );
  const apiKey =
    input.apiKey?.trim() ||
    (record ? decrypt(record) : process.env.LLM_API_KEY?.trim());
  if (!apiKey) throw new AiServiceError("config", "请填写API Key", 400);
  // Unlike the key, these fields are submitted verbatim: blank clears the
  // override and falls back to the env default.
  const overrides = mergeOverrides({
    baseUrl: input.baseUrl !== undefined ? input.baseUrl : record?.baseUrl ?? null,
    model: input.model !== undefined ? input.model : record?.model ?? null,
    thinkingEnabled:
      input.thinkingEnabled !== undefined
        ? input.thinkingEnabled
        : record?.thinkingEnabled ?? null,
  });
  return { ...overrides, apiKey, version: input.expectedVersion };
}

// Small synthetic WAV; never submits a real department recording during a probe.
function probeAudio() {
  const bytes = Buffer.alloc(44 + 3200);
  bytes.write("RIFF");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16000, 24);
  bytes.writeUInt32LE(32000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(3200, 40);
  return new Blob([bytes], { type: "audio/wav" });
}
async function probe(
  config: AiSnapshot,
  audio: boolean,
  userId: number
): Promise<CapabilityCheck> {
  const call = providerCall(
    config,
    audio ? "settings_audio" : "settings_text",
    undefined,
    aiTimeout("AI_PROBE_TIMEOUT_MS", 30_000),
    userId
  );
  let state = "failed";
  try {
    const form = new FormData();
    form.append("file", probeAudio(), "probe.wav");
    form.append("model", config.audioModel);
    form.append("response_format", "json");
    const body = audio
      ? form
      : JSON.stringify({
          model: config.model,
          messages: [{ role: "user", content: "Reply OK" }],
          // 深度思考开启时前几个 token 是 reasoning，上限 8 会把正文截空；
          // 32 足够覆盖一次短思考并验证正文返回。
          max_tokens: 32,
          stream: false,
          ...thinkingParams(config),
        });
    const data = await providerJson(
      await call.fetch(
        audio ? "/v1/audio/transcriptions" : "/v1/chat/completions",
        body
      )
    );
    const choices = data.choices as
      { message?: { content?: unknown } }[] | undefined;
    if (
      audio
        ? typeof data.text !== "string"
        : typeof choices?.[0]?.message?.content !== "string" ||
          !choices[0].message.content.trim()
    )
      throw new AiServiceError("provider", "AI服务检测响应无效");
    state = "passed";
    return {
      state: "passed",
      message: audio ? "转写接口检测通过" : "文本生成检测通过",
    };
  } catch (error) {
    const unavailable =
      error instanceof AiServiceError &&
      error.code === "provider" &&
      error.status === 502;
    return {
      state: unavailable ? "unavailable" : "unknown",
      message: unavailable
        ? "接口认证或权限未通过"
        : "检测未完成或响应异常，请重试",
    };
  } finally {
    call.abort();
    call.finish(state);
  }
}
async function check(config: AiSnapshot, userId: number): Promise<AiChecks> {
  const text = await probe(config, false, userId);
  const audio: CapabilityCheck =
    text.state === "passed"
      ? await probe(config, true, userId)
      : { state: "unknown", message: "文本未通过，未继续检测录音" };
  return { text, audio };
}
export async function testAiSettings(
  input: {
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    thinkingEnabled?: boolean;
    expectedVersion: number;
  },
  userId: number
) {
  return check(draft(input), userId);
}
/** 读远端模型目录：单连接旧接口与逐连接新接口共用同一段实现。 */
async function fetchModelList(config: AiSnapshot, userId: number) {
  const call = providerCall(
    config,
    "settings_models",
    undefined,
    aiTimeout("AI_PROBE_TIMEOUT_MS", 30_000),
    userId
  );
  let state = "failed";
  try {
    const data = await providerJson(
      await call.fetch("/v1/models", undefined)
    );
    const raw = Array.isArray(data.data) ? data.data : [];
    const models: { id: string; ownedBy?: string }[] = [];
    for (const item of raw) {
      const m = item as { id?: unknown; owned_by?: unknown };
      if (typeof m?.id === "string" && m.id.trim())
        models.push({
          id: m.id,
          ownedBy: typeof m.owned_by === "string" ? m.owned_by : undefined,
        });
    }
    if (!models.length)
      throw new AiServiceError("provider", "模型列表为空或格式不正确");
    state = "success";
    return { baseUrl: config.baseUrl, models };
  } finally {
    call.abort();
    call.finish(state);
  }
}
export async function listAiModels(
  input: { apiKey?: string; baseUrl?: string; expectedVersion: number },
  userId: number
) {
  return fetchModelList(draft(input), userId);
}
export async function saveAiSettings(
  input: {
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    thinkingEnabled?: boolean;
    expectedVersion: number;
  },
  userId: number
) {
  const config = draft(input);
  const encrypted = encrypt(config.apiKey); // Refuse missing master before spending quota.
  const checks = await check(config, userId);
  if (checks.text.state !== "passed")
    throw new AiServiceError("provider", "文本检测未通过，原配置已保留", 400);
  // Blank input clears the override (null column, env default applies);
  // undefined keeps whatever the draft already resolved for that field.
  const baseUrlToSave =
    input.baseUrl === undefined
      ? row()?.baseUrl ?? null
      : input.baseUrl.trim() || null;
  const modelToSave =
    input.model === undefined
      ? row()?.model ?? null
      : input.model.trim() || null;
  const thinkingToSave =
    input.thinkingEnabled === undefined
      ? row()?.thinkingEnabled ?? aiDefaults().thinkingEnabled
      : input.thinkingEnabled;
  getDb().transaction(tx => {
    const values = {
      ...encrypted,
      baseUrl: baseUrlToSave,
      model: modelToSave,
      thinkingEnabled: thinkingToSave,
      enabled: true,
      checksJson: checks,
      checkedAt: new Date(),
      updatedBy: userId,
      updatedAt: new Date(),
      version: input.expectedVersion + 1,
    };
    const changed =
      input.expectedVersion === 0
        ? tx
            .insert(aiServiceConfigs)
            .values({ id: 1, ...values })
            .onConflictDoNothing()
            .run().changes
        : tx
            .update(aiServiceConfigs)
            .set(values)
            .where(
              and(
                eq(aiServiceConfigs.id, 1),
                eq(aiServiceConfigs.version, input.expectedVersion)
              )
            )
            .run().changes;
    if (changed !== 1)
      throw new AiServiceError(
        "conflict",
        "配置已变更，原提交未覆盖，请刷新后重试",
        409
      );
    tx.insert(auditLogs)
      .values({
        actorUserId: userId,
        entityType: "ai_service",
        entityId: 1,
        action: "configure",
        afterJson: {
          version: values.version,
          enabled: true,
          baseUrl: values.baseUrl,
          model: values.model,
          thinking: values.thinkingEnabled ? "enabled" : "disabled",
        },
      })
      .run();
  });
  return aiAdminSettings();
}
export function disableAiSettings(expectedVersion: number, userId: number) {
  getDb().transaction(tx => {
    const record = tx
      .select()
      .from(aiServiceConfigs)
      .where(eq(aiServiceConfigs.id, 1))
      .get();
    if ((record?.version ?? 0) !== expectedVersion)
      throw new AiServiceError("conflict", "配置已变更，请刷新后重试", 409);
    // Disabling must work even without a master key or with corrupt ciphertext.
    const values = {
      enabled: false,
      version: expectedVersion + 1,
      updatedBy: userId,
      updatedAt: new Date(),
    };
    const changed = record
      ? tx
          .update(aiServiceConfigs)
          .set(values)
          .where(
            and(
              eq(aiServiceConfigs.id, 1),
              eq(aiServiceConfigs.version, expectedVersion)
            )
          )
          .run().changes
      : tx
          .insert(aiServiceConfigs)
          .values({ id: 1, ...values })
          .onConflictDoNothing()
          .run().changes;
    if (changed !== 1)
      throw new AiServiceError("conflict", "停用配置未更新，请刷新核对", 409);
    tx.insert(auditLogs)
      .values({
        actorUserId: userId,
        entityType: "ai_service",
        entityId: 1,
        action: "disable",
        afterJson: { version: values.version, enabled: false },
      })
      .run();
  });
  return aiAdminSettings();
}

// ── 多连接（接口连接池）：首选连接 → 兜底连接；连接内 首选模型 → 兜底模型 ──

/**
 * 连接表按需自建（幂等并记 schema_migrations），部署不需要单独跑迁移脚本。
 * 每次按真实 schema 校验而不是信任进程内标记：库被旧备份覆盖或换库后能自愈。
 */
function ensureEndpointTable() {
  const sqlite = getSqliteClient();
  const exists = sqlite
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ai_model_endpoints'"
    )
    .get();
  if (!exists) migrateAiEndpointSchema(sqlite);
}
function endpointRows() {
  try {
    ensureEndpointTable();
    return getDb()
      .select()
      .from(aiModelEndpoints)
      .orderBy(aiModelEndpoints.priority, aiModelEndpoints.id)
      .all();
  } catch (error) {
    if (error instanceof AiServiceError) throw error;
    throw new AiServiceError(
      "config",
      "AI连接配置读取异常，请联系管理员检查迁移与数据库"
    );
  }
}
type EndpointRow = ReturnType<typeof endpointRows>[number];
type SingleRecord = ReturnType<typeof row>;

function endpointBaseUrl(value: string | null | undefined) {
  return (value ?? "").trim().replace(/\/$/, "") || aiDefaults().baseUrl;
}

/** 单条连接的可调用快照：地址、Key、首选模型都取该连接自己的值。 */
function endpointSnapshot(
  endpoint: EndpointRow,
  record: SingleRecord,
  thinkingEnabled?: boolean
): AiSnapshot {
  const defaults = aiDefaults();
  return {
    apiKey: decrypt(endpoint),
    baseUrl: endpointBaseUrl(endpoint.baseUrl),
    model: endpoint.model?.trim() || defaults.model,
    audioModel: defaults.audioModel,
    thinkingEnabled: thinkingEnabled ?? record?.thinkingEnabled ?? defaults.thinkingEnabled,
    version: record?.version ?? 0,
  };
}

/** 生效链路：界面展示与实际调用用同一份数据，避免两套真相。 */
function chainSteps(): AiChainStep[] {
  try {
    return chainEntries().map(entry => entry.step);
  } catch {
    return [];
  }
}

/** 管理端视图：表里没有连接时，把旧的单例/env 配置显示为一条「首选连接」。 */
function endpointViews(): AiEndpointView[] {
  const rows = endpointRows();
  const record = row();
  if (!rows.length) {
    const effective = mergeOverrides(record);
    const legacy = record?.checksJson;
    const hasKey = !!(record ? record.encryptedKey : process.env.LLM_API_KEY?.trim());
    return [{
      id: null,
      label: record ? "首选连接" : "环境变量",
      baseUrl: effective.baseUrl,
      hasKey,
      model: effective.model,
      fallbackModel: "",
      enabled: record?.enabled ?? true,
      checks: legacy ? { primary: legacy.text, fallback: null } : null,
      checkedAt: record?.checkedAt?.toISOString() ?? null,
    }];
  }
  return rows.map(endpoint => ({
    id: endpoint.id,
    label: endpoint.label,
    baseUrl: endpointBaseUrl(endpoint.baseUrl),
    hasKey: !!endpoint.encryptedKey,
    model: endpoint.model?.trim() || aiDefaults().model,
    fallbackModel: endpoint.fallbackModel?.trim() || "",
    enabled: endpoint.enabled,
    checks: endpoint.checksJson ?? null,
    checkedAt: endpoint.checkedAt?.toISOString() ?? null,
  }));
}

/** 提交前把每条连接归一成「密文 + 生效地址 + 首选/兜底模型」，缺 Key 的连接直接拒绝。 */
type EndpointDraft = {
  input: EndpointInput;
  cipher: EndpointCipher;
  baseUrl: string;
  model: string;
  fallbackModel: string;
};
function endpointDraft(item: EndpointInput, existing: EndpointRow[]): EndpointDraft {
  const defaults = aiDefaults();
  const name = item.label.trim() || "未命名连接";
  const saved = item.id ? existing.find(endpoint => endpoint.id === item.id) : undefined;
  if (item.id && !saved)
    throw new AiServiceError(
      "conflict",
      `连接「${name}」已被其他管理员删除，请刷新后重试`,
      409
    );
  const apiKey = item.apiKey?.trim();
  // 旧单例（升级后首次打开页面）还没有连接行：沿用单例里已保存的 Key，
  // 否则管理员只是点了保存就被要求重新填一遍 Key。
  const legacy = !existing.length ? row() : undefined;
  const legacyCipher: EndpointCipher | null =
    legacy?.encryptedKey && legacy.nonce && legacy.authTag
      ? { encryptedKey: legacy.encryptedKey, nonce: legacy.nonce, authTag: legacy.authTag }
      : null;
  const cipher: EndpointCipher | null = apiKey
    ? encrypt(apiKey)
    : saved
      ? { encryptedKey: saved.encryptedKey, nonce: saved.nonce, authTag: saved.authTag }
      : legacyCipher;
  if (!cipher)
    throw new AiServiceError("config", `连接「${name}」需要填写 API Key`, 400);
  return {
    input: item,
    cipher,
    baseUrl: endpointBaseUrl(item.baseUrl),
    model: item.model?.trim() || defaults.model,
    fallbackModel: item.fallbackModel?.trim() || "",
  };
}
function draftSnapshot(
  draft: EndpointDraft,
  model: string,
  record: SingleRecord,
  thinkingEnabled?: boolean
): AiSnapshot {
  return {
    apiKey: decrypt(draft.cipher),
    baseUrl: draft.baseUrl,
    model,
    audioModel: aiDefaults().audioModel,
    thinkingEnabled: thinkingEnabled ?? record?.thinkingEnabled ?? aiDefaults().thinkingEnabled,
    version: record?.version ?? 0,
  };
}

/** 一条连接的检测：首选模型必测；首选通过才测兜底模型（省一次真实调用）。 */
async function probeEndpoint(
  draft: EndpointDraft,
  record: SingleRecord,
  userId: number,
  thinkingEnabled?: boolean
): Promise<AiEndpointChecks> {
  const primary = await probe(
    draftSnapshot(draft, draft.model, record, thinkingEnabled),
    false,
    userId
  );
  const fallback =
    primary.state === "passed" && draft.fallbackModel && draft.fallbackModel !== draft.model
      ? await probe(
          draftSnapshot(draft, draft.fallbackModel, record, thinkingEnabled),
          false,
          userId
        )
      : null;
  return { primary, fallback };
}

// Maintainers can select models on administrator-approved destinations only.
// Reject edits before resolving stored credentials or contacting a provider.
function requireManagedEndpoints(
  role: string,
  proposed: readonly { id?: number; apiKey?: string; baseUrl: string }[],
  complete: boolean,
) {
  if (role === "admin") return;
  const saved = endpointRows();
  if (role !== "maintainer" || row()?.enabled === false ||
      (complete && (proposed.length !== saved.length || new Set(proposed.map(item => item.id)).size !== saved.length)) ||
      proposed.some(item => {
        const endpoint = saved.find(entry => entry.id === item.id);
        return !endpoint || item.apiKey !== undefined || item.baseUrl !== endpointBaseUrl(endpoint.baseUrl);
      })) {
    throw new TRPCError({ code: "FORBIDDEN", message: "连接、地址、密钥和总开关由管理员维护" });
  }
}

export async function testAiEndpoint(
  input: {
    endpoint: EndpointInput;
    thinkingEnabled?: boolean;
    expectedVersion: number;
  },
  userId: number,
  role: string
) {
  requireManagedEndpoints(role, [input.endpoint], false);
  const record = row();
  if ((record?.version ?? 0) !== input.expectedVersion)
    throw new AiServiceError(
      "conflict",
      "配置已被其他管理员修改，请刷新后重试",
      409
    );
  return probeEndpoint(
    endpointDraft(input.endpoint, endpointRows()),
    record,
    userId,
    input.thinkingEnabled
  );
}

/** 逐连接「获取模型列表」：只认这条连接的地址与 Key，可用已保存的 Key 免重填。 */
export async function listEndpointModels(
  input: {
    endpoint: { id?: number; baseUrl: string; apiKey?: string };
    expectedVersion: number;
  },
  userId: number,
  role: string
) {
  requireManagedEndpoints(role, [input.endpoint], false);
  const record = row();
  if ((record?.version ?? 0) !== input.expectedVersion)
    throw new AiServiceError(
      "conflict",
      "配置已被其他管理员修改，请刷新后重试",
      409
    );
  const saved = input.endpoint.id
    ? endpointRows().find(endpoint => endpoint.id === input.endpoint.id)
    : undefined;
  const apiKey =
    input.endpoint.apiKey?.trim() ||
    (saved ? decrypt(saved) : process.env.LLM_API_KEY?.trim());
  if (!apiKey)
    throw new AiServiceError("config", "请先填写 API Key 再获取模型列表", 400);
  return fetchModelList(
    {
      apiKey,
      baseUrl: endpointBaseUrl(input.endpoint.baseUrl),
      model: aiDefaults().model,
      audioModel: aiDefaults().audioModel,
      thinkingEnabled: record?.thinkingEnabled ?? aiDefaults().thinkingEnabled,
      version: record?.version ?? 0,
    },
    userId
  );
}

/**
 * 保存连接池：顺序即优先级（提交顺序 = 首选 → 兜底），每条连接带上自己的首选/兜底模型。
 * 保存前逐条真实检测启用连接的首选模型；全部不通才拒绝写入（原配置保留），
 * 单条不通仍保存并在各自连接上标红，好让备用网关先配好、可用时再启用。
 */
export async function saveAiEndpoints(
  input: {
    expectedVersion: number;
    thinkingEnabled?: boolean;
    endpoints: EndpointInput[];
  },
  userId: number,
  role: string
) {
  requireManagedEndpoints(role, input.endpoints, true);
  const record = row();
  if ((record?.version ?? 0) !== input.expectedVersion)
    throw new AiServiceError(
      "conflict",
      "配置已被其他管理员修改，请刷新后重试",
      409
    );
  const existing = endpointRows();
  const drafts = input.endpoints.map(item => endpointDraft(item, existing));
  if (!drafts.some(draft => draft.input.enabled))
    throw new AiServiceError("config", "至少保留一条启用的连接", 400);

  const checks: (AiEndpointChecks | null)[] = [];
  for (const draft of drafts)
    checks.push(
      draft.input.enabled
        ? await probeEndpoint(draft, record, userId, input.thinkingEnabled)
        : null
    );
  if (!checks.some(check => check?.primary.state === "passed"))
    throw new AiServiceError(
      "provider",
      "启用的连接都没有通过检测，原配置已保留",
      400
    );

  const now = new Date();
  const thinking = input.thinkingEnabled ?? record?.thinkingEnabled ?? aiDefaults().thinkingEnabled;
  getDb().transaction(tx => {
    const current = tx.select({ role: users.role, status: users.status, restricted: users.mustChangePassword })
      .from(users).where(eq(users.id, userId)).get();
    if (!current || current.role !== role || current.status !== "approved" || current.restricted)
      throw new TRPCError({ code: "FORBIDDEN", message: "账号权限已变化，请重新登录" });
    const kept = new Set<number>();
    drafts.forEach((draft, index) => {
      const values = {
        label: draft.input.label.trim() || `连接 ${index + 1}`,
        baseUrl: draft.input.baseUrl.trim() ? draft.baseUrl : null,
        ...draft.cipher,
        model: draft.input.model?.trim() || null,
        fallbackModel: draft.fallbackModel || null,
        priority: index,
        enabled: draft.input.enabled,
        checksJson: checks[index],
        checkedAt: checks[index] ? now : null,
        updatedBy: userId,
        updatedAt: now,
      };
      if (draft.input.id) {
        kept.add(draft.input.id);
        tx.update(aiModelEndpoints)
          .set(values)
          .where(eq(aiModelEndpoints.id, draft.input.id))
          .run();
      } else {
        tx.insert(aiModelEndpoints).values(values).run();
      }
    });
    for (const old of existing)
      if (!kept.has(old.id))
        tx.delete(aiModelEndpoints).where(eq(aiModelEndpoints.id, old.id)).run();

    // 单例行只剩总开关/版本/深度思考；地址与模型清空，避免与连接表两份真相打架。
    const single = {
      enabled: true,
      thinkingEnabled: thinking,
      baseUrl: null,
      model: null,
      version: input.expectedVersion + 1,
      updatedBy: userId,
      updatedAt: now,
    };
    const changed = record
      ? tx.update(aiServiceConfigs)
          .set(single)
          .where(
            and(
              eq(aiServiceConfigs.id, 1),
              eq(aiServiceConfigs.version, input.expectedVersion)
            )
          )
          .run().changes
      : tx.insert(aiServiceConfigs)
          .values({
            id: 1,
            encryptedKey: null,
            nonce: null,
            authTag: null,
            checksJson: null,
            checkedAt: null,
            ...single,
          })
          .onConflictDoNothing()
          .run().changes;
    if (changed !== 1)
      throw new AiServiceError(
        "conflict",
        "配置已变更，原提交未覆盖，请刷新后重试",
        409
      );
    tx.insert(auditLogs)
      .values({
        actorUserId: userId,
        entityType: "ai_service",
        entityId: 1,
        action: "configure",
        afterJson: {
          version: single.version,
          enabled: true,
          thinking: thinking ? "enabled" : "disabled",
          endpoints: drafts.map((draft, index) => ({
            label: draft.input.label,
            baseUrl: draft.baseUrl,
            model: draft.model,
            fallbackModel: draft.fallbackModel || null,
            enabled: draft.input.enabled,
            priority: index,
          })),
        },
      })
      .run();
  });
  return aiAdminSettings();
}
