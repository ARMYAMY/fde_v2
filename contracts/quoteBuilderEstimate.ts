import { z } from "zod";
import { BuilderItemSchema, MAX_BUILDER_ITEMS, type BuilderItem } from "./builder";

export const BUILDER_ESTIMATE_VERSION = "builder-ai-v2";

/** 仅同一估算版本、相同服务类型的可变人天可互相校准；驻场是明确人数/周期，不放大。 */
export function builderCalibrationProfile(items: readonly BuilderItem[]): string | null {
  if (items.some(item => item.kind === "outsourcing")) return null;
  const kinds = [...new Set(items.filter(item => item.kind === "custom" || item.kind === "training").map(item => item.kind))].sort();
  return kinds.length ? `${BUILDER_ESTIMATE_VERSION}:${kinds.join("+")}` : null;
}

export const BuilderMemoryReferenceSchema = z.object({
  id: z.number().int().positive(),
  quoteId: z.number().int().positive(),
  revisionNo: z.number().int().min(0).nullable(),
  kind: z.enum(["feedback", "outcome"]),
  quoteNo: z.string().min(1).max(100),
  customerName: z.string().max(200),
  content: z.string().min(1).max(800),
}).strict();
export type BuilderMemoryReference = z.infer<typeof BuilderMemoryReferenceSchema>;

export const BuilderCalibrationSchema = z.object({
  status: z.enum(["applied", "insufficient_samples", "not_calibrated", "not_applicable"]),
  reason: z.string().min(1).max(500),
  profileKey: z.string().min(1).max(120).nullable(),
  version: z.string().min(1).max(128).nullable(),
  sampleCount: z.number().int().min(0),
  independentQuotes: z.number().int().min(0),
  boost: z.number().min(0.8).max(2),
  uncalibratedDays: z.number().min(0).max(MAX_BUILDER_ITEMS * 10_000),
  adjustedDays: z.number().min(0).max(MAX_BUILDER_ITEMS * 10_000),
  adjustments: z.array(z.object({
    itemId: z.string().min(1).max(80),
    beforeDays: z.number().positive().max(10_000),
    afterDays: z.number().positive().max(10_000),
  }).strict()).max(MAX_BUILDER_ITEMS),
}).strict().superRefine((value, ctx) => {
  if (value.status === "applied" && (!value.profileKey || !value.version || value.independentQuotes < 3)) {
    ctx.addIssue({ code: "custom", message: "应用校准必须关联版本与至少三个独立项目" });
  }
  if (value.status !== "applied" && (value.boost !== 1 || value.uncalibratedDays !== value.adjustedDays || value.adjustments.length)) {
    ctx.addIssue({ code: "custom", message: "不适用的校准不能改变工作量" });
  }
});
export type BuilderCalibration = z.infer<typeof BuilderCalibrationSchema>;

export const BUILDER_ESTIMATE_MAX_REQUIREMENT_LENGTH = 20_000;

export const BuilderClarificationAnswerSchema = z.object({
  question: z.string().trim().min(1).max(500),
  answer: z.string().trim().min(1).max(500),
}).strict();
export type BuilderClarificationAnswer = z.infer<typeof BuilderClarificationAnswerSchema>;

export const BuilderEstimateInputSchema = z.object({
  requirement: z.string().trim()
    .min(1, "请填写需要估算的功能与交付范围")
    .max(BUILDER_ESTIMATE_MAX_REQUIREMENT_LENGTH, "需求请控制在 20000 字以内"),
  priceBookId: z.number().int().positive(),
  /** 客户已对追问作出答复：跳过再追问，按现有信息先出初版。 */
  provisional: z.boolean().optional(),
  /** 结构化澄清记录；不写回需求原文，避免重复追问时把问答段落越堆越长。 */
  clarificationAnswers: z.array(BuilderClarificationAnswerSchema).max(12).optional(),
}).strict();
export type BuilderEstimateInput = z.infer<typeof BuilderEstimateInputSchema>;

const ItemIdSchema = z.string().min(1).max(80).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);

// AI 只估工作量。折扣、税目和系数由服务端确定，金额仍由 Builder 计价。
const EstimateItemSchema = BuilderItemSchema.extend({
  id: ItemIdSchema,
  note: z.string().trim().min(1).max(400),
  factor: z.literal(1),
  discountPct: z.null(),
  priceOverride: z.null().optional(),
}).strict().superRefine((item, ctx) => {
  const issue = (field: string, message: string) => ctx.addIssue({ code: "custom", path: [field], message });
  if (item.kind === "hardware") {
    if (item.roleId !== "") issue("roleId", "硬件代采不分配人力角色");
    if (item.taxCategory !== "hardware_13") issue("taxCategory", "硬件代采必须使用硬件代采税目");
    if (item.days !== 0 || item.headcount !== 0 || item.months !== 0) issue("days", "硬件代采不产生人天");
    return;
  }
  if (!item.roleId) issue("roleId", "服务条目必须指定价目表中的人力角色");
  if (item.taxCategory !== "service_6" && item.taxCategory !== "software_license_13" && item.taxCategory !== "tech_dev_0") issue("taxCategory", "服务类条目需使用服务/自研软件/技术开发税目");
  if (item.extraCost !== 0) issue("extraCost", "工作量估算不附加未经核价的费用");
  if (item.kind === "outsourcing") {
    if (item.days !== 0 || item.headcount <= 0 || item.months <= 0) issue("headcount", "外包驻场需提供有效人数和月数，days 为 0");
  } else if (item.days <= 0 || item.headcount !== 0 || item.months !== 0) {
    issue("days", "定制与培训需提供有效人天，不重复计入人月");
  }
});

const ExplanationSchema = z.string().trim().min(1).max(500);

export const BuilderEstimateResultSchema = z.object({
  estimateId: z.string().min(1).max(80),
  memoryReferences: z.array(BuilderMemoryReferenceSchema).max(8),
  calibration: BuilderCalibrationSchema,
  priceBookId: z.number().int().positive(),
  priceBookVersion: z.number().int().positive(),
  priceBookHash: z.string().trim().min(1).max(128),
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(1200),
  items: z.array(EstimateItemSchema).min(1).max(MAX_BUILDER_ITEMS),
  assumptions: z.array(ExplanationSchema).min(1).max(MAX_BUILDER_ITEMS + 31),
  questions: z.array(ExplanationSchema).max(MAX_BUILDER_ITEMS + 31),
  evidence: z.array(z.object({
    itemId: ItemIdSchema,
    // OCR 空白规范化后仍返回原文切片，长度最多为整个需求。
    quote: z.string().trim().min(1).max(BUILDER_ESTIMATE_MAX_REQUIREMENT_LENGTH),
  }).strict()).max(MAX_BUILDER_ITEMS * 5),
}).strict().superRefine((result, ctx) => {
  const ids = new Set<string>();
  result.items.forEach((item, index) => {
    if (ids.has(item.id)) ctx.addIssue({ code: "custom", path: ["items", index, "id"], message: "条目 id 不能重复" });
    ids.add(item.id);
  });
  const grounded = new Set<string>();
  result.evidence.forEach((entry, index) => {
    if (!ids.has(entry.itemId)) ctx.addIssue({ code: "custom", path: ["evidence", index, "itemId"], message: "证据必须关联本次估算条目" });
    grounded.add(entry.itemId);
  });
  result.items.forEach((item, index) => {
    if (!grounded.has(item.id)) ctx.addIssue({ code: "custom", path: ["items", index], message: "估算条目需关联需求原文依据" });
  });
  const adjustable = result.items.filter(item => item.kind === "custom" || item.kind === "training");
  const adjustedDays = Math.round(adjustable.reduce((sum, item) => sum + item.days, 0) * 100) / 100;
  if (Math.abs(adjustedDays - result.calibration.adjustedDays) > 0.000001) {
    ctx.addIssue({ code: "custom", path: ["calibration", "adjustedDays"], message: "校准后人天必须与当前可校准条目守恒" });
  }
  if (result.calibration.status === "applied") {
    if (result.calibration.profileKey !== builderCalibrationProfile(result.items) || Math.round(result.calibration.uncalibratedDays * result.calibration.boost * 100) / 100 !== result.calibration.adjustedDays) {
      ctx.addIssue({ code: "custom", path: ["calibration"], message: "校准适用范围、系数和工作量必须相符" });
    }
    const adjustments = new Map(result.calibration.adjustments.map(entry => [entry.itemId, entry]));
    if (adjustments.size !== result.calibration.adjustments.length || adjustments.size !== adjustable.length || adjustable.some(item => adjustments.get(item.id)?.afterDays !== item.days)) {
      ctx.addIssue({ code: "custom", path: ["calibration", "adjustments"], message: "校准调整必须逐项关联全部可校准服务，不能调整硬件或驻场" });
    }
    const before = Math.round(result.calibration.adjustments.reduce((sum, entry) => sum + entry.beforeDays, 0) * 100) / 100;
    if (before !== result.calibration.uncalibratedDays) ctx.addIssue({ code: "custom", path: ["calibration", "uncalibratedDays"], message: "校准前人天必须与调整记录守恒" });
  }
});
export type BuilderEstimateResult = z.infer<typeof BuilderEstimateResultSchema>;
