/**
 * 客户确认单邮件直发：SMTP 配置（环境变量优先 / 设置页并存）、MIME 组装、
 * 发送留痕与降级提示。密码只在服务端解密使用，读取接口仅返回「是否已保存」。
 */
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { quoteEvents, quoteSettings } from "@db/schema";
import {
  SmtpSettingsSchema,
  type SendConfirmationInput,
  type SmtpSettings,
  type SmtpSettingsStatus,
  type SmtpTestResult,
} from "@contracts/quoteConfirmation";
import { getDb } from "../queries/connection";
import type { QuoteConfirmationDocument } from "@contracts/quoteConfirmation";
import { buildConfirmationPdf } from "./quoteConfirmationPdf";
import { buildConfirmationDocx } from "./quoteConfirmationDocx";
import { loadQuoteConfirmation, recordConfirmationSend } from "./quoteConfirmationService";
import { assertConfirmationExportable } from "./quoteConfirmationGate";
import { SmtpError, withSmtpSession, type SmtpOptions } from "./smtpClient";

const SETTINGS_KEY = "mail.smtp";
const PASSWORD_KEY = "mail.smtp.password";
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX = 6;

const sendTimestamps = new Map<number, number[]>();

export const MAIL_ATTACHMENT_META = {
  pdf: { extension: "pdf", mime: "application/pdf" },
  docx: {
    extension: "docx",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
} as const;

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
  return {
    cipher: encrypted.toString("base64"),
    nonce: nonce.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
  };
}

function decryptSecret(value: { cipher: string; nonce: string; tag: string }): string | null {
  const key = masterKey();
  if (!key) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(value.nonce, "base64"), {
      authTagLength: 16,
    });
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

type StoredSettings = SmtpSettings;

function storedSettings(): StoredSettings | null {
  const raw = readSetting(SETTINGS_KEY);
  if (!raw) return null;
  try {
    const parsed = SmtpSettingsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function storedPassword(): string {
  const raw = readSetting(PASSWORD_KEY);
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw) as { cipher: string; nonce: string; tag: string };
    return decryptSecret(parsed) ?? "";
  } catch {
    return "";
  }
}

function envSettings(): SmtpSettings & { password: string } {
  const secureRaw = (process.env.SMTP_SECURE ?? "").trim().toLowerCase();
  const requireTlsRaw = (process.env.SMTP_REQUIRE_TLS ?? "").trim().toLowerCase();
  const port = Number.parseInt(process.env.SMTP_PORT ?? "", 10);
  return {
    host: (process.env.SMTP_HOST ?? "").trim(),
    port: Number.isFinite(port) && port > 0 ? port : 465,
    secure: secureRaw ? ["1", "true", "yes"].includes(secureRaw) : !(Number.isFinite(port) && port === 587),
    requireTls: requireTlsRaw ? ["1", "true", "yes"].includes(requireTlsRaw) : true,
    user: (process.env.SMTP_USER ?? "").trim(),
    from: (process.env.SMTP_FROM ?? "").trim(),
    fromName: (process.env.SMTP_FROM_NAME ?? "").trim(),
    password: (process.env.SMTP_PASS ?? "").trim(),
  };
}

function envConfigured(): boolean {
  const env = envSettings();
  return Boolean(env.host && env.from);
}

export type ResolvedSmtp = { options: SmtpOptions; from: string; fromName: string; source: "env" | "settings" };

export function resolveSmtp(): ResolvedSmtp | null {
  if (envConfigured()) {
    const env = envSettings();
    return {
      source: "env",
      from: env.from,
      fromName: env.fromName || "FDE 技术交付中心",
      options: {
        host: env.host,
        port: env.port,
        secure: env.secure,
        requireTls: env.requireTls,
        user: env.user,
        password: env.password,
      },
    };
  }
  const stored = storedSettings();
  if (!stored || !stored.host || !stored.from) return null;
  return {
    source: "settings",
    from: stored.from,
    fromName: stored.fromName || "FDE 技术交付中心",
    options: {
      host: stored.host,
      port: stored.port,
      secure: stored.secure,
      requireTls: stored.requireTls,
      user: stored.user,
      password: storedPassword(),
    },
  };
}

export function smtpStatus(): SmtpSettingsStatus {
  const resolved = resolveSmtp();
  const stored = storedSettings();
  const env = envSettings();
  const passwordSaved = Boolean(readSetting(PASSWORD_KEY));
  if (resolved) {
    return {
      configured: true,
      source: resolved.source,
      host: resolved.options.host,
      port: resolved.options.port,
      secure: resolved.options.secure,
      user: resolved.options.user,
      from: resolved.from,
      fromName: resolved.fromName,
      passwordSaved: resolved.source === "settings" ? passwordSaved : Boolean(env.password),
      missing: [],
    };
  }
  const candidate = stored ?? env;
  const missing: string[] = [];
  if (!candidate.host) missing.push("SMTP_HOST");
  if (!candidate.from) missing.push("SMTP_FROM");
  if (candidate.user && !(passwordSaved || env.password)) missing.push("SMTP_PASS");
  if (env.host && !env.from) missing.push("SMTP_FROM");
  return {
    configured: false,
    source: stored ? "settings" : "none",
    host: candidate.host ?? "",
    port: candidate.port ?? 465,
    secure: candidate.secure ?? true,
    user: candidate.user ?? "",
    from: candidate.from ?? "",
    fromName: candidate.fromName ?? "",
    passwordSaved,
    missing,
  };
}

export function saveSmtpSettings(
  input: SmtpSettings & { password?: string },
  actor: { id: number; role: string },
) {
  if (actor.role !== "admin") throw new TRPCError({ code: "FORBIDDEN", message: "只有管理员可以修改邮件配置" });
  const parsed = SmtpSettingsSchema.parse(input);
  writeSetting(SETTINGS_KEY, JSON.stringify(parsed));
  if (input.password) {
    const encrypted = encryptSecret(input.password);
    if (!encrypted) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "未配置 AI_CONFIG_ENCRYPTION_KEY，无法安全保存邮件密码；请改用环境变量 SMTP_PASS",
      });
    }
    writeSetting(PASSWORD_KEY, JSON.stringify(encrypted));
  }
  return smtpStatus();
}

export function clearSmtpPassword(actor: { id: number; role: string }) {
  if (actor.role !== "admin") throw new TRPCError({ code: "FORBIDDEN", message: "只有管理员可以修改邮件配置" });
  const db = getDb();
  db.delete(quoteSettings).where(eq(quoteSettings.key, PASSWORD_KEY)).run();
  return smtpStatus();
}

/** 测试连接：EHLO（+ STARTTLS + AUTH）+ NOOP，不发送邮件。 */
export async function testSmtpConnection(): Promise<SmtpTestResult> {
  const resolved = resolveSmtp();
  if (!resolved) {
    return { ok: false, message: "SMTP 尚未配置", detail: "请先填写 SMTP_HOST / SMTP_FROM（或环境变量）" };
  }
  const started = Date.now();
  try {
    await withSmtpSession({ ...resolved.options, timeoutMs: 12_000 }, async session => {
      await session.close();
    });
    return {
      ok: true,
      message: `连接成功（${resolveSmtp()?.source === "env" ? "环境变量" : "设置页"}配置，${Date.now() - started}ms）`,
      detail: `${resolved.options.host}:${resolved.options.port} ${resolved.options.secure ? "SMTPS" : "SMTP+STARTTLS"}`,
    };
  } catch (error) {
    return {
      ok: false,
      message: (error as SmtpError).message || "连接失败",
      detail: `${resolved.options.host}:${resolved.options.port}`,
    };
  }
}

export type MailAttachment = { filename: string; mime: string; content: Buffer };

function base64Lines(value: Buffer | string, width = 76): string {
  const base64 = Buffer.isBuffer(value) ? value.toString("base64") : Buffer.from(value, "utf8").toString("base64");
  return (base64.match(new RegExp(`.{1,${width}}`, "g")) ?? []).join("\r\n");
}

function encodeHeaderText(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

function formatAddress(name: string, email: string): string {
  const safeName = name.replace(/["\\\r\n]/g, "").trim();
  return safeName ? `${encodeHeaderText(safeName)} <${email}>` : `<${email}>`;
}

function formatRfc2822Date(date: Date): string {
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${days[date.getUTCDay()]}, ${pad(date.getUTCDate())} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} +0000`;
}

export function buildMimeMessage(input: {
  fromName: string;
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  attachments: MailAttachment[];
}): string {
  const boundary = `fde-confirm-${randomUUID().slice(0, 12)}`;
  const domain = input.from.split("@")[1] || "fde.local";
  const headerLines = [
    `From: ${formatAddress(input.fromName, input.from)}`,
    `To: ${input.to.join(", ")}`,
    ...(input.cc.length ? [`Cc: ${input.cc.join(", ")}`] : []),
    `Subject: ${encodeHeaderText(input.subject)}`,
    `Date: ${formatRfc2822Date(new Date())}`,
    `Message-ID: <${randomUUID()}@${domain}>`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
  ];

  const body = [
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(input.body),
  ];

  for (const attachment of input.attachments) {
    const encodedName = encodeHeaderText(attachment.filename);
    body.push(
      `--${boundary}`,
      `Content-Type: ${attachment.mime}; name="${encodedName}"`,
      "Content-Transfer-Encoding: base64",
      `Content-Disposition: attachment; filename="${encodedName}"`,
      "",
      base64Lines(attachment.content),
    );
  }
  body.push(`--${boundary}--`, "");
  return `${headerLines.join("\r\n")}\r\n\r\n${body.join("\r\n")}`;
}

function assertRateLimit(userId: number) {
  const now = Date.now();
  const history = (sendTimestamps.get(userId) ?? []).filter(at => now - at < RATE_LIMIT_WINDOW_MS);
  if (history.length >= RATE_LIMIT_MAX) {
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: `发送过于频繁（10 分钟内最多 ${RATE_LIMIT_MAX} 次），请稍后再试`,
    });
  }
  history.push(now);
  sendTimestamps.set(userId, history);
}

function safeFilename(doc: { quoteNo: string; customerName: string; summary: { revisionNo: number } }, extension: string) {
  const customer = doc.customerName.replace(/[\\/:*?"<>|\r\n]/g, "").slice(0, 40) || "客户";
  return `客户需求与报价确认单-${customer}-${doc.quoteNo}-v${doc.summary.revisionNo}.${extension}`;
}

export async function buildConfirmationAttachments(
  doc: QuoteConfirmationDocument,
  kinds: Array<"pdf" | "docx">,
): Promise<MailAttachment[]> {
  const attachments: MailAttachment[] = [];
  for (const kind of kinds) {
    if (kind === "docx") {
      attachments.push({
        filename: safeFilename(doc, MAIL_ATTACHMENT_META.docx.extension),
        mime: MAIL_ATTACHMENT_META.docx.mime,
        content: buildConfirmationDocx(doc),
      });
      continue;
    }
    attachments.push({
      filename: safeFilename(doc, MAIL_ATTACHMENT_META.pdf.extension),
      mime: MAIL_ATTACHMENT_META.pdf.mime,
      content: await buildConfirmationPdf(doc),
    });
  }
  return attachments;
}

export async function sendQuoteConfirmation(
  actor: { id: number; role: string; displayName?: string | null },
  input: SendConfirmationInput,
) {
  const resolved = resolveSmtp();
  if (!resolved) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "SMTP 尚未配置，暂不能直接发送邮件；可先复制文本或下载 Word / PDF 后手动发送给客户",
    });
  }
  const doc = await loadQuoteConfirmation(input.quoteId);
  if (actor.role !== "admin" && doc.ownerUserId !== actor.id) {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有报价负责人或管理员可以发送客户确认单" });
  }
  assertConfirmationExportable(doc);
  assertRateLimit(actor.id);
  const started = Date.now();
  const attachments = await buildConfirmationAttachments(doc, input.attachments);
  const message = buildMimeMessage({
    fromName: resolved.fromName,
    from: resolved.from,
    to: input.to,
    cc: input.cc,
    subject: input.subject,
    body: input.body,
    attachments,
  });
  const kinds: Array<"pdf" | "docx"> = input.attachments.length ? input.attachments : ["pdf"];

  try {
    await withSmtpSession({ ...resolved.options, timeoutMs: 30_000 }, async session => {
      await session.send({ from: resolved.from, to: [...input.to, ...input.cc], message });
    });
  } catch (error) {
    recordConfirmationSend({
      quoteId: doc.quoteId,
      quoteNo: doc.quoteNo,
      revisionNo: doc.summary.revisionNo,
      recipients: input.to,
      cc: input.cc,
      attachmentKinds: kinds,
      status: "failed",
      error: (error as Error).message.slice(0, 300),
      actorUserId: actor.id,
    });
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `邮件发送失败：${(error as Error).message}`,
    });
  }

  recordConfirmationSend({
    quoteId: doc.quoteId,
    quoteNo: doc.quoteNo,
    revisionNo: doc.summary.revisionNo,
    recipients: input.to,
    cc: input.cc,
    attachmentKinds: kinds,
    status: "sent",
    actorUserId: actor.id,
  });
  try {
    getDb()
      .insert(quoteEvents)
      .values({
        quoteId: doc.quoteId,
        revisionNo: doc.summary.revisionNo,
        eventType: "exported",
        summary: `发送客户确认单 v${doc.summary.revisionNo} 至 ${input.to.length} 位收件人（${kinds.join(" / ")}）`,
        metadataJson: {
          kind: "confirmation_mail",
          recipientCount: input.to.length,
          ccCount: input.cc.length,
          attachments: kinds,
        },
        actorUserId: actor.id,
      })
      .run();
  } catch {
    // 留痕失败不影响已成功的投递结果。
  }

  return {
    ok: true,
    message: `已发送给 ${input.to.length} 位收件人`,
    recipients: input.to.length,
    attachments: kinds.map(kind => MAIL_ATTACHMENT_META[kind].extension),
    durationMs: Date.now() - started,
  };
}
