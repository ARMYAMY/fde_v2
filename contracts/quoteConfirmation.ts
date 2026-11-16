/**
 * 客户确认单（Quote Confirmation）契约
 *
 * 目标：把报价确认阶段「需要客户拍板的问题」变成客户可直接收到的确认单。
 * 红线：本契约只承载对客信息（问题、我方默认假设、金额口径、签署栏），
 * 不得出现成本、毛利、红线、内部参数、审批阈值等非对客字段。
 */
import { z } from "zod";

/** 生成规则键：用于同规则去重与人工覆盖追踪；人工新增用 manual-<n>。 */
export const ConfirmationItemSourceSchema = z.enum(["auto", "manual"]);
export type ConfirmationItemSource = z.infer<typeof ConfirmationItemSourceSchema>;

/** 客户回复形式：是/否 + 补充说明，或填空。 */
export const ConfirmationReplyModeSchema = z.enum(["yes_no_note", "fill_blank"]);
export type ConfirmationReplyMode = z.infer<typeof ConfirmationReplyModeSchema>;

export const CONFIRMATION_REPLY_MODE_LABELS: Record<ConfirmationReplyMode, string> = {
  yes_no_note: "同意 / 修改（补充说明）",
  fill_blank: "客户填写",
};

export const ConfirmationItemSchema = z.object({
  id: z.string().trim().min(1).max(80),
  /** 生成规则键（auto）或 manual-<随机>；不进入客户文本。 */
  ruleKey: z.string().trim().min(1).max(80),
  /** 主题，客户可见，如「文档与 OCR」。 */
  topic: z.string().trim().min(1).max(40),
  /** 客户化问题，客户可见。 */
  question: z.string().trim().min(1).max(500),
  /** 我方默认假设，客户可见；为空表示暂未给出默认口径。 */
  assumption: z.string().trim().max(500).default(""),
  replyMode: ConfirmationReplyModeSchema.default("yes_no_note"),
  /** 填空提示（replyMode=fill_blank 时展示）。 */
  placeholder: z.string().trim().max(120).optional(),
  source: ConfirmationItemSourceSchema.default("auto"),
});
export type ConfirmationItem = z.infer<typeof ConfirmationItemSchema>;

export const MAX_CONFIRMATION_ITEMS = 40;
export const ConfirmationItemsSchema = z.array(ConfirmationItemSchema).max(MAX_CONFIRMATION_ITEMS);

export const QuoteConfirmationIdSchema = z.object({ quoteId: z.number().int().positive() });

export const UpdateConfirmationItemsInputSchema = z.object({
  quoteId: z.number().int().positive(),
  items: ConfirmationItemsSchema,
});
export type UpdateConfirmationItemsInput = z.infer<typeof UpdateConfirmationItemsInputSchema>;

/** 报价摘要：全部字段均可在客户文档中出现，且以后端报价数据为准。 */
export const ConfirmationSummarySchema = z.object({
  mode: z.enum(["product", "project"]),
  modeLabel: z.string().min(1),
  priceModeLabel: z.string().min(1),
  revisionNo: z.number().int().min(0),
  priceBookVersion: z.number().int().min(0),
    subtotalText: z.string().min(1),
  discountText: z.string().min(1),
  taxText: z.string().min(1),
  totalText: z.string().min(1),
  totalChinese: z.string().min(1),
  currency: z.literal("CNY"),
  validUntil: z.string().nullable(),
  workloadText: z.string().min(1),
  deliveryText: z.string().min(1),
  lineCount: z.number().int().min(0),
  highlights: z.array(z.string().max(200)).max(12),
});
export type ConfirmationSummary = z.infer<typeof ConfirmationSummarySchema>;

export const ConfirmationPartySchema = z.object({
  name: z.string().min(1),
  contactName: z.string().max(80).nullable(),
  contactPhone: z.string().max(40).nullable(),
  contactEmail: z.string().max(120).nullable(),
});
export type ConfirmationParty = z.infer<typeof ConfirmationPartySchema>;

export const QuoteConfirmationDocumentSchema = z.object({
  quoteId: z.number().int().positive(),
  quoteNo: z.string().min(1),
  title: z.string().min(1),
  customerName: z.string().min(1),
  status: z.string().min(1),
  statusLabel: z.string().min(1),
  ownerName: z.string().min(1),
  issuedOn: z.string().min(1),
  generatedAt: z.string().min(1),
  replyDeadline: z.string().min(1),
  replyDeadlineDays: z.number().int().min(1).max(90),
  customer: ConfirmationPartySchema,
  vendor: ConfirmationPartySchema,
  summary: ConfirmationSummarySchema,
  items: ConfirmationItemsSchema,
  itemsEdited: z.boolean(),
  savedAt: z.string().nullable(),
});
export type QuoteConfirmationDocument = z.infer<typeof QuoteConfirmationDocumentSchema>;

export const ConfirmationCopyKindSchema = z.enum(["im", "email"]);
export type ConfirmationCopyKind = z.infer<typeof ConfirmationCopyKindSchema>;

export const ConfirmationDocumentFormatSchema = z.enum(["docx", "pdf"]);
export type ConfirmationDocumentFormat = z.infer<typeof ConfirmationDocumentFormatSchema>;

export const ConfirmationCopyOutputSchema = z.object({
  kind: ConfirmationCopyKindSchema,
  text: z.string().min(1),
});
export type ConfirmationCopyOutput = z.infer<typeof ConfirmationCopyOutputSchema>;

/** 邮件发送：收件人 1..5、抄送 0..5，主题与正文必填，附件可选（PDF / Word）。 */
const EmailSchema = z.string().trim().min(5).max(160).refine(
  value => /^[^\s@,;:"()[\]<>]+@[^\s@,;:"()[\]<>]+\.[^\s@,;:"()[\]<>]{2,}$/.test(value),
  "邮箱格式不正确",
);

export const SendConfirmationInputSchema = z.object({
  quoteId: z.number().int().positive(),
  to: z.array(EmailSchema).min(1, "请填写收件人").max(5, "收件人最多 5 个"),
  cc: z.array(EmailSchema).max(5, "抄送最多 5 个").default([]),
  subject: z.string().trim().min(1, "请填写邮件主题").max(200),
  body: z.string().trim().min(1, "请填写邮件正文").max(8000),
  attachments: z.array(ConfirmationDocumentFormatSchema).max(2).default(["pdf"]),
});
export type SendConfirmationInput = z.infer<typeof SendConfirmationInputSchema>;

export const SendConfirmationResultSchema = z.object({
  ok: z.boolean(),
  message: z.string(),
  recipients: z.number().int().min(0),
  attachments: z.array(z.string()),
  durationMs: z.number().int().min(0),
});
export type SendConfirmationResult = z.infer<typeof SendConfirmationResultSchema>;

export const SendRecordSchema = z.object({
  id: z.number().int().positive(),
  quoteNo: z.string().min(1),
  revisionNo: z.number().int().min(0),
  recipientCount: z.number().int().min(0),
  attachmentKinds: z.array(z.string()),
  status: z.enum(["sent", "failed"]),
  error: z.string().nullable(),
  actorName: z.string().min(1),
  createdAt: z.string().min(1),
});
export type SendRecord = z.infer<typeof SendRecordSchema>;

/** SMTP 设置：密码只写不读，读取接口只返回「是否已配置」。 */
export const SmtpSettingsSchema = z.object({
  host: z.string().trim().max(200).default(""),
  port: z.number().int().min(1).max(65535).default(465),
  secure: z.boolean().default(true),
  user: z.string().trim().max(200).default(""),
  from: z.string().trim().max(200).default(""),
  fromName: z.string().trim().max(120).default(""),
  requireTls: z.boolean().default(true),
});
export type SmtpSettings = z.infer<typeof SmtpSettingsSchema>;

export const SmtpSettingsStatusSchema = z.object({
  configured: z.boolean(),
  source: z.enum(["env", "settings", "none"]),
  host: z.string(),
  port: z.number().int(),
  secure: z.boolean(),
  user: z.string(),
  from: z.string(),
  fromName: z.string(),
  passwordSaved: z.boolean(),
  missing: z.array(z.string()),
});
export type SmtpSettingsStatus = z.infer<typeof SmtpSettingsStatusSchema>;

export const SaveSmtpSettingsInputSchema = SmtpSettingsSchema.extend({
  /** 留空表示不修改已保存密码。 */
  password: z.string().max(200).optional(),
});
export type SaveSmtpSettingsInput = z.infer<typeof SaveSmtpSettingsInputSchema>;

export const SmtpTestResultSchema = z.object({
  ok: z.boolean(),
  message: z.string(),
  detail: z.string().nullable(),
});
export type SmtpTestResult = z.infer<typeof SmtpTestResultSchema>;

// ---------------------------------------------------------------------------
// 飞书对接（2026-11-16 增量）：默认降级 = 复制文本；配置 webhook 后可直推。
// 凭据只存 quote_settings（加密）/环境变量，任何接口不回显密钥本体。
// ---------------------------------------------------------------------------

/** 飞书通道：目前支持群机器人 webhook；app 自建应用后续按需扩展。 */
export const FeishuChannelSchema = z.enum(["webhook"]);
export type FeishuChannel = z.infer<typeof FeishuChannelSchema>;

export const FeishuStatusSchema = z.object({
  configured: z.boolean(),
  source: z.enum(["env", "settings", "none"]),
  channel: FeishuChannelSchema,
  /** 对客提示：如「群机器人」；不含密钥。 */
  targetLabel: z.string(),
  missing: z.array(z.string()),
});
export type FeishuStatus = z.infer<typeof FeishuStatusSchema>;

export const SaveFeishuSettingsInputSchema = z.object({
  /** https://open.feishu.cn/open-apis/bot/v2/hook/… */
  webhookUrl: z
    .string()
    .trim()
    .max(300)
    .refine(
      value => value === "" || /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[\w-]{8,}$/.test(value),
      "webhook 地址格式不正确（应为 open.feishu.cn 群机器人地址）",
    ),
});
export type SaveFeishuSettingsInput = z.infer<typeof SaveFeishuSettingsInputSchema>;

export const SendFeishuInputSchema = z.object({
  quoteId: z.number().int().positive(),
  /** markdown 文本（对客内容，后端仍走 sanitize 兜底）。 */
  markdown: z.string().trim().min(1).max(8000),
});
export type SendFeishuInput = z.infer<typeof SendFeishuInputSchema>;

export const SendFeishuResultSchema = z.object({
  ok: z.boolean(),
  message: z.string(),
  durationMs: z.number().int().min(0),
});
export type SendFeishuResult = z.infer<typeof SendFeishuResultSchema>;
