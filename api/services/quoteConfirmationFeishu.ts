/**
 * 飞书推送（群机器人 webhook）：
 * - 凭据只从环境变量 FEISHU_WEBHOOK_URL 或 quote_settings（AES-GCM 加密）读取，接口不回显。
 * - 未配置时不报错：前端按钮禁用并给「去设置」说明，降级路径 = 复制文本。
 * - 发送结果复用 quote_confirmation_sends 留痕（attachment_kinds 记 "feishu"）。
 * - webhook 地址只允许 open.feishu.cn 群机器人域，防止把内部内容推到任意 URL。
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { quoteEvents, quoteSettings } from "@db/schema";
import {
  SaveFeishuSettingsInputSchema,
  type FeishuStatus,
  type SendFeishuInput,
  type SendFeishuResult,
} from "@contracts/quoteConfirmation";
import { getDb } from "../queries/connection";
import { loadQuoteConfirmation, recordConfirmationSend } from "./quoteConfirmationService";
import { assertConfirmationExportable } from "./quoteConfirmationGate";
import { containsInternalTerm, sanitizeCustomerText } from "./quoteConfirmationRules";

const SETTINGS_KEY = "feishu.webhook";
const WEBHOOK_PATTERN = /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[\w-]{8,}$/;

function masterKey(): Buffer | null {
  const value = process.env.AI_CONFIG_ENCRYPTION_KEY || "";
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== 32 || bytes.toString("base64") !== value) return null;
  return bytes;
}

function encryptSecret(plain: string): { cipher: string; nonce: string; tag: string } | null {
  const key = masterKey();
  if (!key) return null;
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return { cipher: encrypted.toString("base64"), nonce: nonce.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

function decryptSecret(value: { cipher: string; nonce: string; tag: string }): string | null {
  const key = masterKey();
  if (!key) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(value.nonce, "base64"), { authTagLength: 16 });
    decipher.setAuthTag(Buffer.from(value.tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(value.cipher, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

function readSetting(key: string): string | null {
  try {
    return getDb().select().from(quoteSettings).where(eq(quoteSettings.key, key)).get()?.value ?? null;
  } catch {
    return null;
  }
}

function writeSetting(key: string, value: string) {
  getDb()
    .insert(quoteSettings)
    .values({ key, value, updatedAt: new Date() })
    .onConflictDoUpdate({ target: quoteSettings.key, set: { value, updatedAt: new Date() } })
    .run();
}

function storedWebhook(): string | null {
  const raw = readSetting(SETTINGS_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { cipher: string; nonce: string; tag: string };
    const plain = decryptSecret(parsed);
    return plain && WEBHOOK_PATTERN.test(plain) ? plain : null;
  } catch {
    return null;
  }
}

function envWebhook(): string | null {
  const value = (process.env.FEISHU_WEBHOOK_URL ?? "").trim();
  return WEBHOOK_PATTERN.test(value) ? value : null;
}

export function resolveFeishuWebhook(): { url: string; source: "env" | "settings" } | null {
  return envWebhook() ? { url: envWebhook()!, source: "env" } : storedWebhook() ? { url: storedWebhook()!, source: "settings" } : null;
}

export function feishuStatus(): FeishuStatus {
  const resolved = resolveFeishuWebhook();
  if (resolved) {
    return { configured: true, source: resolved.source, channel: "webhook", targetLabel: "飞书群机器人", missing: [] };
  }
  const missing: string[] = [];
  if (!envWebhook() && !readSetting(SETTINGS_KEY)) missing.push("FEISHU_WEBHOOK_URL");
  else if (!storedWebhook()) missing.push("FEISHU_WEBHOOK_URL");
  return { configured: false, source: readSetting(SETTINGS_KEY) ? "settings" : "none", channel: "webhook", targetLabel: "飞书群机器人", missing };
}

export function saveFeishuSettings(input: { webhookUrl: string }, actor: { id: number; role: string }) {
  if (actor.role !== "admin") throw new TRPCError({ code: "FORBIDDEN", message: "只有管理员可以修改飞书配置" });
  const parsed = SaveFeishuSettingsInputSchema.parse(input);
  if (!parsed.webhookUrl) {
    getDb().delete(quoteSettings).where(eq(quoteSettings.key, SETTINGS_KEY)).run();
    return feishuStatus();
  }
  const encrypted = encryptSecret(parsed.webhookUrl);
  if (!encrypted) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "未配置 AI_CONFIG_ENCRYPTION_KEY，无法安全保存飞书 webhook；请改用环境变量 FEISHU_WEBHOOK_URL",
    });
  }
  writeSetting(SETTINGS_KEY, JSON.stringify(encrypted));
  return feishuStatus();
}

/** 发送前兜底：逐行过滤内部词，命中即替换，防止 markdown 绕过前端校验。 */
function sanitizeMarkdown(markdown: string): string {
  return markdown
    .split(/\r?\n/)
    .map(line => (containsInternalTerm(line) ? sanitizeCustomerText(line) : line))
    .join("\n");
}

const FEISHU_TIMEOUT_MS = 10_000;
const feishuTimestamps = new Map<number, number[]>();
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX = 6;

function assertRateLimit(userId: number) {
  const now = Date.now();
  const history = (feishuTimestamps.get(userId) ?? []).filter(at => now - at < RATE_LIMIT_WINDOW_MS);
  if (history.length >= RATE_LIMIT_MAX) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: `发送过于频繁（10 分钟内最多 ${RATE_LIMIT_MAX} 次），请稍后再试` });
  }
  history.push(now);
  feishuTimestamps.set(userId, history);
}

export async function sendQuoteConfirmationFeishu(
  actor: { id: number; role: string },
  input: SendFeishuInput,
): Promise<SendFeishuResult> {
  const resolved = resolveFeishuWebhook();
  if (!resolved) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "飞书尚未配置，暂不能直接推送；可先复制确认清单文本粘贴到飞书，管理员配置群机器人后即可一键推送",
    });
  }
  const doc = await loadQuoteConfirmation(input.quoteId);
  if (actor.role !== "admin" && doc.ownerUserId !== actor.id) {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有报价负责人或管理员可以推送客户确认单" });
  }
  assertConfirmationExportable(doc);
  assertRateLimit(actor.id);
  const markdown = sanitizeMarkdown(input.markdown);
  const started = Date.now();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FEISHU_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(resolved.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ msg_type: "text", content: { text: markdown.replace(/[*#>`]/g, "") } }),
      signal: controller.signal,
    });
  } catch (error) {
    recordFeishuSend(doc, actor, "failed", (error as Error).message);
    const reason = (error as Error).name === "AbortError" ? "请求超时（10 秒）" : (error as Error).message;
    throw new TRPCError({ code: "BAD_REQUEST", message: `飞书推送失败：${reason}` });
  } finally {
    clearTimeout(timer);
  }

  // 群机器人成功返回 {"code":0,...} 或 200 空体；非 0 code 给出可读原因。
  let feishuMessage = "";
  if (response.ok) {
    try {
      const payload = (await response.json()) as { code?: number; msg?: string };
      if (payload.code != null && payload.code !== 0) feishuMessage = payload.msg || `飞书返回错误码 ${payload.code}`;
    } catch {
      // 200 非 JSON 视为成功。
    }
  } else {
    feishuMessage = `HTTP ${response.status}`;
  }

  if (!response.ok || feishuMessage) {
    recordFeishuSend(doc, actor, "failed", feishuMessage);
    throw new TRPCError({ code: "BAD_REQUEST", message: `飞书推送失败：${feishuMessage}` });
  }

  recordFeishuSend(doc, actor, "sent", null);
  try {
    getDb()
      .insert(quoteEvents)
      .values({
        quoteId: doc.quoteId,
        revisionNo: doc.summary.revisionNo,
        eventType: "exported",
        summary: `推送客户确认单 v${doc.summary.revisionNo} 到飞书（${resolved.source === "env" ? "环境变量" : "设置页"}配置的群机器人）`,
        metadataJson: { kind: "confirmation_feishu", channel: "webhook" },
        actorUserId: actor.id,
      })
      .run();
  } catch {
    // 留痕失败不影响已成功的投递结果。
  }

  return { ok: true, message: "已推送到飞书群", durationMs: Date.now() - started };
}

function recordFeishuSend(
  doc: Awaited<ReturnType<typeof loadQuoteConfirmation>>,
  actor: { id: number },
  status: "sent" | "failed",
  error: string | null,
) {
  recordConfirmationSend({
    quoteId: doc.quoteId,
    quoteNo: doc.quoteNo,
    revisionNo: doc.summary.revisionNo,
    recipients: ["feishu:webhook"],
    cc: [],
    attachmentKinds: ["feishu"],
    status,
    error,
    actorUserId: actor.id,
  });
}
