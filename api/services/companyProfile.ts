/**
 * 系统级公司（乙方）单一事实来源（读取端合并视图）。
 * 存储复用并行任务已建立的 quote_settings:company.profile（quoteContractTemplate.loadCompanyProfile
 * 同一份数据），扩展 website 字段；写入采用「读-合并-写回」，与 quoteContract.saveCompany
 * 双向兼容（谁写都不丢字段）。未配置时各默认值与历史硬编码行为完全一致。
 */
import { eq } from "drizzle-orm";
import { quoteSettings } from "@db/schema";
import { getDb } from "../queries/connection";

export type CompanyProfileView = {
  /** 报价单/确认单上的公司全称 */
  fullName: string;
  /** 页脚官网（留空则不显示） */
  website: string;
  /** 乙方默认联系电话（单据 presentation.ownerPhone 优先，为空回落此值） */
  defaultOwnerPhone: string;
  /** 乙方默认联系邮箱 */
  defaultOwnerEmail: string;
};

export const DEFAULT_COMPANY_PROFILE: CompanyProfileView = {
  fullName: "北京神州鲲泰信息技术有限公司 · FDE 技术交付中心",
  website: "fde.shenzhoukuntai.com",
  defaultOwnerPhone: "",
  defaultOwnerEmail: "",
};

const PROFILE_KEY = "company.profile";
const WEBSITE_KEY = "company.website";

/** 解析 company.profile JSON；非法/缺失回落空对象（不抛错）。 */
function readProfileRaw(): Record<string, unknown> {
  try {
    const raw = getDb()
      .select({ value: quoteSettings.value })
      .from(quoteSettings)
      .where(eq(quoteSettings.key, PROFILE_KEY))
      .limit(1)
      .get()?.value;
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function readWebsiteSetting(): string {
  try {
    return getDb()
      .select({ value: quoteSettings.value })
      .from(quoteSettings)
      .where(eq(quoteSettings.key, WEBSITE_KEY))
      .limit(1)
      .get()?.value ?? "";
  } catch {
    return "";
  }
}

/** 读取系统级公司配置；缺失字段回落默认值。 */
export function getCompanyProfile(): CompanyProfileView {
  const profile = readProfileRaw();
  const text = (value: unknown, max: number): string =>
    typeof value === "string" && value.trim() ? value.trim().slice(0, max) : "";
  const fullName = text(profile.name, 200) || DEFAULT_COMPANY_PROFILE.fullName;
  const website = text(profile.website, 200) || readWebsiteSetting().trim().slice(0, 200) || DEFAULT_COMPANY_PROFILE.website;
  const phone = text(profile.contactPhone, 40) || DEFAULT_COMPANY_PROFILE.defaultOwnerPhone;
  const email = text(profile.contactEmail, 120) || DEFAULT_COMPANY_PROFILE.defaultOwnerEmail;
  return { fullName, website, defaultOwnerPhone: phone, defaultOwnerEmail: email };
}

/**
 * 合并写入（仅管理员 router 调用）：读现有 company.profile，合并非空字段后写回，
 * 保证与 quoteContract.saveCompany 谁后写都不丢字段。null/空串字段从 JSON 中移除（回落默认值）。
 */
export function writeCompanyProfilePatch(patch: {
  fullName?: string | null;
  website?: string | null;
  defaultOwnerPhone?: string | null;
  defaultOwnerEmail?: string | null;
}): CompanyProfileView {
  const db = getDb();
  const current = readProfileRaw();
  const next: Record<string, unknown> = { ...current };
  const assign = (key: string, value: string | null | undefined, max: number) => {
    if (value == null) return; // 未提供的字段不动
    const text = value.trim().slice(0, max);
    if (text) next[key] = text;
    else delete next[key];
  };
  assign("name", patch.fullName, 200);
  assign("contactPhone", patch.defaultOwnerPhone, 40);
  assign("contactEmail", patch.defaultOwnerEmail, 120);
  if (patch.website !== undefined) {
    const site = patch.website?.trim().slice(0, 200) ?? "";
    // website 同步进 JSON；单独键留作兼容读
    if (site) next.website = site;
    else delete next.website;
    db.delete(quoteSettings).where(eq(quoteSettings.key, WEBSITE_KEY)).run();
    if (site) {
      db.insert(quoteSettings)
        .values({ key: WEBSITE_KEY, value: site, updatedAt: new Date() })
        .onConflictDoUpdate({ target: quoteSettings.key, set: { value: site, updatedAt: new Date() } })
        .run();
    }
  }
  if (Object.keys(next).length > 0) {
    const json = JSON.stringify(next);
    db.insert(quoteSettings)
      .values({ key: PROFILE_KEY, value: json, updatedAt: new Date() })
      .onConflictDoUpdate({ target: quoteSettings.key, set: { value: json, updatedAt: new Date() } })
      .run();
  }
  return getCompanyProfile();
}
