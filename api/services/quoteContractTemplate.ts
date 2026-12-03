/**
 * 合同法务条款模板与公司抬头配置。
 *
 * 集中存储在 quote_settings（与价目表/SMTP 同一实践）：
 * - contract.template：法务基础条款（管理员可改，改后只影响新生成的合同草稿）
 * - company.profile：我方公司抬头与收款账户（与报价单/确认单同源，一处配置处处生效）
 * 无配置时使用公开版演示抬头和章节占位文字。
 */
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { quoteSettings } from "@db/schema";
import {
  ContractClausesSchema,
  LegacyContractTemplateSchema,
  type ContractClauses,
} from "@contracts/quoteContract";
import { getDb } from "../queries/connection";
import { containsInternalTerm } from "./quoteConfirmationRules";

export const CONTRACT_TEMPLATE_KEY = "contract.template";
export const COMPANY_PROFILE_KEY = "company.profile";

/** 公开版演示抬头。实际公司与收款信息由管理员在私有部署中配置。 */
export const DEFAULT_COMPANY_PROFILE = {
  name: "演示科技有限公司",
  contactName: null as string | null,
  contactPhone: null as string | null,
  contactEmail: null as string | null,
  address: "" as string | null,
  taxNo: "" as string | null,
  bankName: "" as string | null,
  bankAccount: "" as string | null,
  bankCode: "" as string | null,
};

export type CompanyProfile = typeof DEFAULT_COMPANY_PROFILE;

const TEXT_KEY_SPAN: Record<keyof CompanyProfile, number> = {
  name: 200,
  contactName: 80,
  contactPhone: 40,
  contactEmail: 120,
  address: 200,
  taxNo: 40,
  bankName: 120,
  bankAccount: 40,
  bankCode: 40,
};

/** 公开版仅提供章节占位，管理员可配置获准使用的实际条款。 */
export const DEFAULT_CONTRACT_TEMPLATE: ContractClauses = {
  purchaseService: "【演示占位】采购及服务内容由双方另行填写并确认，本段仅用于演示合同编辑与导出。",
  serviceTerm: "【演示占位】服务期限由双方另行填写并确认，本段仅用于演示合同编辑与导出。",
  payment: "【演示占位】付款安排由双方另行填写并确认，本段仅用于演示合同编辑与导出。",
  acceptance: "【演示占位】验收安排由双方另行填写并确认，本段仅用于演示合同编辑与导出。",
  intellectualProperty: "【演示占位】知识产权由双方另行填写并确认，本段仅用于演示合同编辑与导出。",
  confidentialityCompliance: "【演示占位】保密与合规由双方另行填写并确认，本段仅用于演示合同编辑与导出。",
  liability: "【演示占位】责任约定由双方另行填写并确认，本段仅用于演示合同编辑与导出。",
  forceMajeure: "【演示占位】不可抗力由双方另行填写并确认，本段仅用于演示合同编辑与导出。",
  disputeResolution: "【演示占位】争议处理由双方另行填写并确认，本段仅用于演示合同编辑与导出。",
  effectiveness: "【演示占位】生效条件由双方另行填写并确认，本段仅用于演示合同编辑与导出。",
  otherTerms: "【演示占位】其他约定由双方另行填写并确认，本段仅用于演示合同编辑与导出。",
};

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

function readProfileRaw(): Record<string, unknown> {
  const raw = readSetting(COMPANY_PROFILE_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 旧版 7 条条款 → 11 章条款：已有编辑内容按语义搬迁，缺失章节用默认文本补齐。 */
export function contractClausesFromLegacy(raw: unknown): ContractClauses | null {
  const parsed = LegacyContractTemplateSchema.safeParse(raw);
  if (!parsed.success) return null;
  const legacy = parsed.data;
  return {
    ...DEFAULT_CONTRACT_TEMPLATE,
    payment: legacy.paymentTerms,
    acceptance: legacy.deliveryAcceptance,
    intellectualProperty: legacy.intellectualProperty,
    confidentialityCompliance: legacy.confidentiality,
    liability: legacy.liability,
    disputeResolution: legacy.disputeResolution,
    otherTerms: `${DEFAULT_CONTRACT_TEMPLATE.otherTerms}\n\n【质保与售后】\n${legacy.warranty}`,
  };
}

/** 读取法务条款模板：quote_settings 覆盖 + 内置默认兜底；旧 7 字段配置自动映射到 11 章。 */
export function loadContractTemplate(): ContractClauses {
  const raw = readSetting(CONTRACT_TEMPLATE_KEY);
  if (!raw) return { ...DEFAULT_CONTRACT_TEMPLATE };
  try {
    const value = JSON.parse(raw);
    const parsed = ContractClausesSchema.safeParse(value);
    if (parsed.success) return parsed.data;
    const legacy = contractClausesFromLegacy(value);
    if (legacy) return legacy;
  } catch {
    // 配置损坏时回落默认，不让合同生成被坏配置阻塞。
  }
  return { ...DEFAULT_CONTRACT_TEMPLATE };
}

/** 保存法务条款模板（仅管理员）。 */
export function saveContractTemplate(actor: { role: string }, template: ContractClauses) {
  if (actor.role !== "admin") {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有管理员可以维护合同条款模板" });
  }
  const parsed = ContractClausesSchema.parse(template);
  for (const text of Object.values(parsed)) {
    const hit = containsInternalTerm(text);
    if (hit) throw new TRPCError({ code: "BAD_REQUEST", message: `合同模板不能包含内部核算信息（命中「${hit}」）` });
  }
  writeSetting(CONTRACT_TEMPLATE_KEY, JSON.stringify(parsed));
  return parsed;
}

/** 读取我方公司抬头与收款账户：合并视图，缺失字段回落默认。 */
export function loadCompanyProfile(): CompanyProfile {
  const profile = readProfileRaw();
  const out = { ...DEFAULT_COMPANY_PROFILE };
  for (const key of Object.keys(TEXT_KEY_SPAN) as Array<keyof CompanyProfile>) {
    const value = profile[key];
    if (typeof value === "string" && value.trim()) out[key] = value.trim().slice(0, TEXT_KEY_SPAN[key]);
  }
  return out;
}

/** 保存我方公司抬头（仅管理员）：读-合并-写回，保留其它模块写入的字段。 */
export function saveCompanyProfile(
  actor: { role: string },
  input: Partial<Record<keyof CompanyProfile, string | null>>,
) {
  if (actor.role !== "admin") {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有管理员可以维护公司抬头" });
  }
  if (input.name !== undefined && input.name !== null && !input.name.trim()) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "公司名称不能为空" });
  }
  const current = readProfileRaw();
  const next: Record<string, unknown> = { ...current };
  for (const key of Object.keys(TEXT_KEY_SPAN) as Array<keyof CompanyProfile>) {
    if (!(key in input)) continue;
    const raw = input[key];
    if (raw == null) continue;
    const text = raw.trim().slice(0, TEXT_KEY_SPAN[key]);
    if (text) next[key] = text;
    else delete next[key];
  }
  writeSetting(COMPANY_PROFILE_KEY, JSON.stringify(next));
  return loadCompanyProfile();
}
