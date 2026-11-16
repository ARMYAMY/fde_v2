/**
 * 合同法务条款模板与公司抬头配置。
 *
 * 集中存储在 quote_settings（与价目表/SMTP 同一实践）：
 * - contract.template：法务基础条款（管理员可改，改后只影响新生成的合同草稿）
 * - company.profile：我方公司抬头（与报价单/确认单同源，一处配置处处生效）
 * 无配置时使用内置默认文本，行为与既有 VENDOR_PARTY 常量保持一致。
 */
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { quoteSettings } from "@db/schema";
import {
  ContractTemplateSchema,
  type ContractTemplate,
} from "@contracts/quoteContract";
import { getDb } from "../queries/connection";

export const CONTRACT_TEMPLATE_KEY = "contract.template";
export const COMPANY_PROFILE_KEY = "company.profile";

/** 我方抬头默认值：与 quoteConfirmationService.VENDOR_PARTY 同源；写入配置后两处共同生效。 */
export const DEFAULT_COMPANY_PROFILE = {
  name: "神州数码集团 · 神州鲲泰 · FDE 技术交付中心",
  contactName: null as string | null,
  contactPhone: null as string | null,
  contactEmail: null as string | null,
};

export type CompanyProfile = typeof DEFAULT_COMPANY_PROFILE;

const CompanyProfileShape = {
  name: "string",
  contactName: "string | null",
  contactPhone: "string | null",
  contactEmail: "string | null",
} as const;

/** 国内 IT 软硬一体服务类合同的标准法务条款默认文本。 */
export const DEFAULT_CONTRACT_TEMPLATE: ContractTemplate = {
  paymentTerms: [
    "1. 本合同价款以双方确认的报价单（见附件引用）为唯一计价依据，价税合计以合同文本为准。",
    "2. 付款节点：合同签订后 5 个工作日内，甲方支付合同总价 30% 作为预付款；主要交付物上线验收通过后 5 个工作日内支付 60%；质保期满且无未决问题后 10 个工作日内支付剩余 10% 尾款。",
    "3. 每期付款前，乙方应向甲方开具等额合法有效的增值税发票（服务类 6% / 货物类 13%，以报价明细税目为准）；甲方收到合规发票后起算付款期限。",
    "4. 甲方逾期付款的，每逾期一日按逾期金额的万分之五向乙方支付违约金；逾期超过 30 日的，乙方有权暂停后续交付并书面通知甲方。",
  ].join("\n"),
  deliveryAcceptance: [
    "1. 乙方按本合同附件「交付物清单」约定的范围、进度与质量标准交付，具体交付物以报价明细行逐项对应。",
    "2. 分阶段交付的，每一阶段完成后乙方书面通知甲方进入验收；甲方应在收到通知后 10 个工作日内完成验收并书面反馈，逾期未反馈且未提出书面异议的视为验收通过。",
    "3. 验收标准以双方确认的报价单交付范围说明及本合同约定为准；验收不合格的，甲方应一次性列明全部不合格项，乙方在 15 个工作日内免费修复后重新提请验收。",
    "4. 硬件部分按装箱单验收，甲方应在到货后 5 个工作日内完成开箱验收；外观与数量异议应在开箱验收时一并提出。",
    "5. 验收通过并不免除乙方对隐蔽质量缺陷的质保责任。",
  ].join("\n"),
  intellectualProperty: [
    "1. 甲方在合同价款全部结清后，取得乙方为本项目定制开发成果（含交付的模型、代码、文档及配置）的知识产权；未结清前，上述成果的知识产权归乙方所有，甲方仅在付款进度范围内享有使用权。",
    "2. 乙方既有通用框架、工具链与方法论的知识产权归乙方所有；乙方授予甲方在本项目范围内永久、免费、不可撤销的使用许可。",
    "3. 乙方保证交付成果不侵犯任何第三方知识产权；因交付成果侵权导致甲方损失的，由乙方承担全部责任并使甲方免受损害。",
    "4. 甲方提供的业务数据、资料与品牌素材的知识产权归甲方；乙方仅在本合同目的范围内使用。",
  ].join("\n"),
  confidentiality: [
    "1. 双方对在磋商、签订与履行本合同过程中知悉的对方商业秘密、技术资料、经营数据与客户信息负有保密义务。",
    "2. 保密期限：自本合同签订之日起 3 年，合同解除或终止不影响保密义务的存续。",
    "3. 下列情形不视为泄密：(1) 该信息已进入公有领域且非因接收方过错；(2) 接收方在获取前已合法持有；(3) 依据法律法规或有权机关要求必须披露的（应在允许范围内事先通知对方）。",
    "4. 违反保密义务的一方应赔偿由此给对方造成的全部直接损失。",
  ].join("\n"),
  warranty: [
    "1. 质保期：软件与定制开发部分自终验通过之日起 12 个月；硬件部分按原厂质保（不低于 12 个月，以原厂保修条款为准），乙方代采并提供统一的质保受理入口。",
    "2. 质保期内，乙方对交付成果自身缺陷提供免费修复；响应口径：工作日 9:00–18:00 电话与远程支持 2 小时内响应，影响使用的故障 1 个工作日内提供临时规避方案。",
    "3. 质保范围不含：因甲方擅自修改、第三方运维操作、不可抗力或甲方环境变更导致的故障（可提供有偿修复，费用口径另行商定）。",
    "4. 质保期满后，乙方可继续提供有偿维保服务，费用标准届时另签补充协议。",
  ].join("\n"),
  liability: [
    "1. 任何一方违反本合同约定的，应赔偿由此给守约方造成的直接损失。",
    "2. 乙方逾期交付的，每逾期一日按合同总价的万分之五向甲方支付违约金；逾期超过 30 日的，甲方有权解除合同并要求退还相应未交付部分的已付款项。",
    "3. 双方在本合同项下的违约金与赔偿合计以合同价税合计金额为上限；间接损失、预期利益损失不属于赔偿范围，但故意或重大过失造成的损失除外。",
    "4. 因不可抗力导致不能履约的，受影响方应在 5 个工作日内书面通知对方并提供证明，双方按影响程度协商变更或解除合同，互不承担违约责任。",
  ].join("\n"),
  disputeResolution: [
    "1. 本合同的订立、效力、解释、履行与争议解决均适用中华人民共和国法律。",
    "2. 因本合同引起的或与本合同有关的任何争议，双方应首先友好协商解决；协商不成的，任何一方均有权向乙方所在地有管辖权的人民法院提起诉讼（如双方另有仲裁约定的，以约定为准）。",
    "3. 争议解决期间，除争议事项外的其他条款应继续履行。",
    "4. 本合同一式贰份，甲乙双方各执壹份，自双方签字盖章之日起生效。",
  ].join("\n"),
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

/** 读取法务条款模板：quote_settings 覆盖 + 内置默认兜底；字段缺失时回落默认。 */
export function loadContractTemplate(): ContractTemplate {
  const raw = readSetting(CONTRACT_TEMPLATE_KEY);
  if (!raw) return { ...DEFAULT_CONTRACT_TEMPLATE };
  try {
    const parsed = ContractTemplateSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch {
    // 配置损坏时回落默认，不让合同生成被坏配置阻塞。
  }
  return { ...DEFAULT_CONTRACT_TEMPLATE };
}

/** 保存法务条款模板（仅管理员）。 */
export function saveContractTemplate(actor: { role: string }, template: ContractTemplate) {
  if (actor.role !== "admin") {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有管理员可以维护合同条款模板" });
  }
  const parsed = ContractTemplateSchema.parse(template);
  writeSetting(CONTRACT_TEMPLATE_KEY, JSON.stringify(parsed));
  return parsed;
}

/** 读取我方公司抬头：与报价单/确认单同源（quote_settings:company.profile）。 */
export function loadCompanyProfile(): CompanyProfile {
  const raw = readSetting(COMPANY_PROFILE_KEY);
  if (!raw) return { ...DEFAULT_COMPANY_PROFILE };
  try {
    const value = JSON.parse(raw) as Partial<CompanyProfile>;
    if (typeof value.name !== "string" || !value.name.trim()) return { ...DEFAULT_COMPANY_PROFILE };
    return {
      name: value.name.trim().slice(0, 200),
      contactName: typeof value.contactName === "string" ? value.contactName.slice(0, 80) : null,
      contactPhone: typeof value.contactPhone === "string" ? value.contactPhone.slice(0, 40) : null,
      contactEmail: typeof value.contactEmail === "string" ? value.contactEmail.slice(0, 120) : null,
    };
  } catch {
    return { ...DEFAULT_COMPANY_PROFILE };
  }
}

/** 保存我方公司抬头（仅管理员）；确认单/合同后续生成均读此处。 */
export function saveCompanyProfile(actor: { role: string }, profile: CompanyProfile) {
  if (actor.role !== "admin") {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有管理员可以维护公司抬头" });
  }
  const name = profile.name?.trim();
  if (!name) throw new TRPCError({ code: "BAD_REQUEST", message: "公司抬头不能为空" });
  const normalized: CompanyProfile = {
    name: name.slice(0, 200),
    contactName: profile.contactName?.trim() ? profile.contactName.trim().slice(0, 80) : null,
    contactPhone: profile.contactPhone?.trim() ? profile.contactPhone.trim().slice(0, 40) : null,
    contactEmail: profile.contactEmail?.trim() ? profile.contactEmail.trim().slice(0, 120) : null,
  };
  writeSetting(COMPANY_PROFILE_KEY, JSON.stringify(normalized));
  return normalized;
}

void CompanyProfileShape;
