/**
 * 合同法务条款模板与公司抬头配置。
 *
 * 集中存储在 quote_settings（与价目表/SMTP 同一实践）：
 * - contract.template：法务基础条款（管理员可改，改后只影响新生成的合同草稿）
 * - company.profile：我方公司抬头与收款账户（与报价单/确认单同源，一处配置处处生效）
 * 无配置时使用内置默认文本（对齐《服务销售合同》11 章与真实收款信息）。
 */
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { quoteSettings } from "@db/schema";
import {
  ContractClausesSchema,
  DEFAULT_SERVICE_TERM_CLAUSE,
  LegacyContractTemplateSchema,
  type ContractClauses,
} from "@contracts/quoteContract";
import { getDb } from "../queries/connection";
import { containsInternalTerm } from "./quoteConfirmationRules";

export const CONTRACT_TEMPLATE_KEY = "contract.template";
export const COMPANY_PROFILE_KEY = "company.profile";

/** 我方抬头与收款账户默认值：银行信息取自《Agent 部署+运维+邮件处理销售合同》。 */
export const DEFAULT_COMPANY_PROFILE = {
  name: "神州数码集团 · 神州鲲泰 · FDE 技术交付中心",
  contactName: null as string | null,
  contactPhone: null as string | null,
  contactEmail: null as string | null,
  address: "北京市海淀区上地九街 9 号 3 层 30 号" as string | null,
  taxNo: "" as string | null,
  bankName: "招商银行股份有限公司北京双榆树支行" as string | null,
  bankAccount: "110915322310301" as string | null,
  bankCode: "308100005086" as string | null,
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

/** 国内服务销售合同的标准法务条款默认文本（对齐真实合同 11 章，已做对客口径清洗）。 */
export const DEFAULT_CONTRACT_TEMPLATE: ContractClauses = {
  purchaseService: [
    "1. 甲方应通过向乙方发送采购订单（详见附件一）的方式采购本合同项下具体产品及服务；采购订单经双方盖章后生效，乙方应根据采购订单约定向甲方交付订购的产品及服务。",
    "2. 双方应根据采购订单中的约定完成服务交付验收；平台建设的具体规格、验收标准、阶段和进度、里程碑、交付时间等详见采购订单。",
    "3. 软件产品的交付：乙方应于采购订单约定的时间向甲方交付/开通相关软件，软件的授权起始时间为甲方收到乙方指定邮箱发出的账号及密码之日起计算；如甲方未在约定时间内收到，应及时联系乙方。",
    "4. 本合同及采购订单下包含实施的，具体内容及交付等以采购订单约定为准。",
  ].join("\n"),
  serviceTerm: DEFAULT_SERVICE_TERM_CLAUSE,
  payment: [
    "1. 甲方以电汇方式支付本合同约定款项。甲方取得发票并不代表服务款已付清，服务款已付清以甲方服务款全部到达乙方指定账户为标准。甲方付清全款后如未能收到发票，应在付清全款之日起 10 个工作日内向乙方索要，逾期不索要的，视为甲方已收到发票；发票税率以双方确认的采购订单为准。",
    "2. 付款节点：甲方应于本合同签订之日起  日内向乙方支付本合同项下约定的首期款项，其余款项按采购订单及双方书面确认的节点支付。",
    "3. 结算方式：双方同意合同项下所有款项均以人民币结算及支付；合同价格的任何变更均须以双方书面确认为准。",
    "4. 乙方指定收款账户及数电发票接收邮箱以本合同签署页载明的信息为准；公司名称、地址、税号、开户行、账号与行号见签署页。",
  ].join("\n"),
  acceptance: [
    "1. 乙方依据本合同及采购订单约定向甲方提供产品及服务，甲方应在乙方提供服务后 3 日内完成产品及服务内容的验收确认；如有异议，应在验收期内以书面方式向乙方提出。",
    "2. 甲方在上述期限内既不签署验收报告，也未向乙方提出书面异议的，视为甲方验收合格，乙方已完全履行合同义务；如采购订单对服务验收及交付另有约定，以采购订单约定为准。",
    "3. 验收报告使用附件二格式，由服务提供方与服务接受方盖章确认；验收不合格的，甲方应一次性列明全部不合格项，乙方修复后重新提请验收。",
  ].join("\n"),
  intellectualProperty: [
    "1. 知识产权及其他权益：除本协议或采购订单另有约定外，本协议项下产品及软件的知识产权及相关权益均归乙方所有，且乙方不提供产品的源代码；未经乙方书面许可，甲方不得对本合同约定产品进行任何参数、代码等的修改，亦不得对产品进行编译、反编译等操作；由于甲方自行改动或修改导致产品不能正常运营或产品效果降低的，乙方不承担任何责任。",
    "2. 权利转让约定：未经对方书面同意，任何一方不得将本合同项下的权利义务转让给第三方。",
    "3. 甲方数据和资料：对于甲方提供给乙方的有关甲方或甲方客户产品的资料（包括但不限于产品信息、宣传页面信息、图片、图样设计、促销资料、大模型和算法资源、乙方非公开政策性文件或其他资料）和甲方数据，其知识产权、所有权及相关权益均由甲方享有；甲方特此授权乙方将甲方数据和资料用于为提供本协议约定服务之目的而进行合理使用。",
    "4. 甲方知悉，使用乙方平台及软件服务时不需要输入个人信息、商业秘密和其他值得保护的智力成果；如在使用过程中造成上述信息的泄露或丢失，甲方应自行承担责任。",
  ].join("\n"),
  confidentialityCompliance: [
    "1. 「保密信息」是指：（a）本协议及所有采购订单的存在及内容；（b）根据本协议或与本协议有关的、涉及任何主要合同方或其关联方的任何信息，不论以何种媒介或格式披露，只要该等信息被标记或描述为保密，或一个合理人会将其理解为保密信息；（c）就甲方而言，所有甲方数据和员工个人信息、甲方资料、甲方商业秘密、生成式人工智能产品/服务产出成果；（d）衍生自上述信息的任何信息、备忘录、注释、分析、数据、副本、流程、方法或产品。",
    "2. 使用和披露：在本协议有效期内以及本协议终止后五（5）年内，各主要合同方和各方均承诺：（a）仅将保密信息用于本协议项下预期的用途；（b）除特别允许的情况外，不得向任何人披露任何保密信息；（c）采取合理措施，避免对保密信息的未经授权使用或披露。",
    "3. 如甲方利用乙方平台调用其他大模型 API 开发的产品和应用，应由甲方自行进行互联网信息服务算法备案、具有舆论属性或社会动员能力的互联网信息服务安全评估、上线备案等合规程序，以及其他法律法规及政策所要求的审批、备案、评估及流程，并按相关规定和主管机关要求真实、准确地公示使用的大模型及其他模型的情况。",
    "4. 如甲方在中国大陆以外地区使用乙方平台及软件，应遵守当地（包括但不限于美国、欧盟和/或其他政府机关等外国实体）的全部法律、法规、政策的限制与监督，不得将乙方软件平台及基于软件平台开发的任何产品转售、出口或转移至受监管控制的特定国家和特定人士。",
    "5. 甲方在中国大陆地区使用乙方软件及服务过程中，应遵守《中华人民共和国刑法》《中华人民共和国反不正当竞争法》《中华人民共和国网络安全法》《中华人民共和国数据安全法》《中华人民共和国个人信息保护法》《互联网信息服务算法推荐管理规定》《互联网信息服务深度合成管理规定》《生成式人工智能服务管理暂行办法》《具有舆论属性或社会动员能力的互联网信息服务安全评估规定》《互联网新闻信息服务新技术新应用安全评估管理规定》《网络信息内容生态治理规定》等相关法律法规及政策，维护互联网秩序和网络安全，不得利用产品发布危害国家安全的、破坏民族团结的、扰乱社会秩序的、有歧视性的、不正当的言论，或侵害任何第三方的合法权益。",
    "6. 如甲方利用乙方软件及服务创建虚拟人物，需保证虚拟人物的形象、头像、名称、人物设定及创建过程中的数据和内容均不侵犯第三方知识产权、肖像权、名誉权、隐私权、个人信息保护权等合法权益，不会利用虚拟人物从事任何可能构成不正当竞争的行为。",
  ].join("\n"),
  liability: [
    "1. 甲方逾期付款的，自逾期之日起 30 日（含 30 日）内，每日须按逾期支付款项金额千分之一的标准向乙方支付违约金。甲方逾期 30 日仍未付清合同款项的，甲方除需向乙方支付合同总金额的 30% 作为违约金外，还应赔偿乙方因此产生的全部损失，同时乙方保留解除本合同的权利。",
    "2. 如因乙方原因造成项目逾期，每日按逾期提供服务金额千分之一的标准向甲方支付违约金，但乙方所支付的违约金不超过逾期提供服务金额的 10%。",
    "3. 因甲方提供的用户信息不准确而引起的任何法律纠纷和由此导致的任何赔偿责任，由甲方自行承担，同时甲方仍须按照本合同约定履行付款义务。",
    "4. 甲方在购买服务之前，需确保服务产品运行状态良好，乙方保留对这些设备进行检测的权利。",
    "5. 在服务过程中，非因乙方过错原因造成的服务延迟及所有损失，乙方不承担任何责任。",
    "6. 甲方逾期付款的，乙方有权拒绝向甲方（或甲方指定的用户）提供服务至甲方付清服务款项时止，逾期提供服务或暂停服务造成的期限缺失不予顺延和补充，同时乙方不承担任何违约责任。",
    "7. 本合同项下的服务是乙方专为甲方而准备的，非因乙方过错原因，甲方拒绝接受符合合同约定的服务（包括甲方中途退订服务），视为甲方单方违约；甲方除应向乙方支付其拒绝接受部分（或中途退订服务部分）服务的全部价款外，还应承担本合同总金额的 30% 作为违约金并赔偿乙方因此产生的损失。甲方已交付预付款的，预付款不予退还。",
    "8. 甲方未能按照本合同约定履行付款义务，乙方提请司法机关处理的，甲方承诺承担乙方因此而产生的所有律师委托代理费用和其他实现债权的费用。",
    "9. 双方一致同意：乙方不对本合同项下任何间接损失、数据的丢失或不准确、可期待利益损失及第三方损失承担赔偿责任，即使乙方在事前已被告知发生上述损害的可能性；此约定在本合同终止后仍然有效。",
    "10. 甲方应确保提供给乙方的或在使用产品过程中输入的原始数据和资料（如有）来源合法合规，不侵犯任何第三方的合法权益；对于需要获得第三方明示同意或授权的，已取得相应证明，否则甲方承担所有不利后果。若甲方提供的原始数据中包含终端用户或任何第三方的相关个人信息、重要数据等，甲方保证其收集和提供上述信息的行为已遵循合法、正当、必要的原则。甲方同意乙方有权在提供本合同所述产品及服务的范围内对数据进行处理。",
    "11. 甲方应保证甲方、甲方用户或其授权的任何第三方在使用本合同约定产品或服务时履行信息安全的义务，不会使用任何手段篡改历史对话或不遵守产品规则，也不会通过输入内容诱导生成违反相关法律法规、恶意对抗过滤机制、形成不友善对话、干扰服务正常运行以及侵犯他人或乙方合法权益的输出；如因此受到任何第三方投诉或给第三方/乙方造成损失的，乙方有权要求甲方及甲方授权的第三方停止使用本合同约定产品，同时要求甲方赔偿因此给乙方造成的全部损失。",
  ].join("\n"),
  forceMajeure: [
    "1. 乙方对由于如下原因引起的服务产品损坏不负任何责任：（1）甲方使用疏忽及错误操作；（2）第三方行为（经乙方同意的除外）；（3）服务产品外部原因（例如电源波动或断电等，除非上述变动在服务产品的允许技术指标范围内）；（4）不可抗力，包括战争、火灾、洪水、台风、地震、政策变化或其他人力不可抗拒之事件；（5）乙方因发生较大面积传播的突发性传染性疾病导致逾期履行合同义务的。",
    "2. 由于不可抗力的原因致使无法履行合同时，发生不可抗力的一方应及时通知对方，并在不可抗力结束后七日内将不可抗力的详情、事故发生地政府或其他机构的证明文件以及其他相关材料提交给对方，经事件发生地公证机关证明后，可免担负不可抗力部分的责任。",
    "3. 发生不可抗力事件时，甲乙双方应积极寻求合理的解决方法，并尽一切努力减轻不可抗力产生的后果；若不可抗力事件持续六十日，甲乙双方可友好协商解决本合同是否继续履行或终止的问题。",
    "4. 双方均应理解，本合同约定产品及服务项目的最终成果是依托于 AI 技术提供的人工智能服务，不应视为互联网新闻信息，不能代替专业领域从业人员对甲方及甲方员工、最终用户问题的解答；相关回答基于依赖于甲方提供的数据、信息及产品的训练所使用的有限数据，故生成的结果仅可以作为参考，并不代表任何一方的观点或意见，乙方也不对甲方或甲方员工、合作伙伴或最终用户等使用本合同产品所做的任何判断、行为等产生的后果承担任何责任。",
  ].join("\n"),
  disputeResolution: [
    "任何因本合同引起的纠纷，双方应友好协商解决；无法协商的，应依法向合同签订地有管辖权的人民法院提起诉讼。",
  ].join("\n"),
  effectiveness: [
    "1. 本合同经双方加盖合同专用章或公章之日起生效。",
    "2. 本合同生效后，甲乙双方均不得随意变更或解除合同。如一方需要变更合同，双方需另行签订补充协议确认变更事项，补充协议在加盖双方公章或合同专用章之日起生效；如若双方未就变更事项签订补充协议，提出变更方仍应依本合同约定继续履行，否则视为违约。",
  ].join("\n"),
  otherTerms: [
    "1. 甲方承诺具备签订、履行本合同所需的资格、资质和能力，包括应持有中华人民共和国法律法规所要求的一切证明、批准、许可和其他任何证明文件，甲方应根据乙方的要求向乙方提供合法的权属证明或者其他证明文件。",
    "2. 甲方应为乙方服务做好准备条件，并有义务提供乙方服务时所必要的支持和许可，包括但不限于为完成服务所需的信息、数据、文档、用机时间、设施、进出服务场所的许可文件、服务场所协助人员、电源、电脑设备支持等。",
    "3. 甲方同意，乙方可以将与甲方的合作案例及介绍等信息作为乙方对外宣传的资料和推广信息，同时授权乙方在各类商业宣传中（包括但不限于传统媒体、数字媒体、广告、展会及第三方评奖等场景）使用甲方的企业名称及品牌标识、经脱敏处理的项目信息、乙方创作的项目成果展示材料（截图或演示视频等）；乙方保留对案例创作成果的著作权及合理使用权。如在宣传过程中涉及甲方项目成果、敏感信息等的对外宣传，乙方应通过指定邮箱向甲方报备并获得确认。",
    "4. 乙方保证，服务将由符合资格的人员以符合公认的工业标准和惯例的专业方式提供。除上述明示规定外，乙方不就按本合同提供的服务作出任何明示或默示的保证，也不对服务的结果作出任何保证；乙方的全部责任（如有），包括但不限于因合同、侵权、违约或违反保证或其他引起的责任，在任何情况下不应超过甲方按本合同已支付的费用。",
    "5. 甲方同意，乙方有权自行决定由其一家或多家关联公司全部或部分履行本合同项下的条款。",
    "6. 如果乙方在签订本合同后发现甲方或甲方的关联公司对乙方或乙方的关联公司有超期欠款的，乙方可以单方终止履行本合同且无须向甲方承担任何责任。",
    "7. 本合同一式肆份，双方各持贰份，具有同等效力。合同附件经双方确认后作为本合同不可分割的组成部分，与本合同具有同等法律效力。",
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
