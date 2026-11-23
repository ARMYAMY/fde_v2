import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { aiServiceConfigs, auditLogs } from "@db/schema";
import type { AiChecks, AiStatus, CapabilityCheck } from "@contracts/aiService";
import { getDb } from "../queries/connection";
import { AiServiceError } from "./aiResources";
import {
  aiTimeout,
  providerCall,
  providerJson,
  thinkingParams,
  type AiSnapshot,
} from "./aiProvider";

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
function decrypt(record: NonNullable<ReturnType<typeof row>>) {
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
export function resolveAiConfig(): AiSnapshot {
  const record = row();
  if (record && !record.enabled)
    throw new AiServiceError("disabled", "团队AI已停用，请联系管理员");
  const apiKey = record ? decrypt(record) : process.env.LLM_API_KEY?.trim();
  if (!apiKey)
    throw new AiServiceError("config", "AI服务尚未配置，请联系管理员");
  return {
    ...mergeOverrides(record),
    apiKey,
    version: record?.version ?? 0,
  };
}
export function aiServiceStatus(): AiStatus {
  try {
    const record = row();
    if (record && !record.enabled)
      return { state: "disabled", version: record.version };
    if (!record && !process.env.LLM_API_KEY?.trim())
      return { state: "unconfigured", version: 0 };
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
export async function listAiModels(
  input: { apiKey?: string; baseUrl?: string; expectedVersion: number },
  userId: number
) {
  const config = draft(input);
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
