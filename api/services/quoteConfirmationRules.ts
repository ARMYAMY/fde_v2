/**
 * 客户确认事项规则引擎（确定性、无外部依赖、无 AI）。
 *
 * 输入全部来自报价当前版本与呈现配置（均为对客数据），输出客户可直接回答的问题。
 * 任何包含内部核算语义（成本/毛利/红线/内部/利润/底价）的句子都会被替换为通用口径，
 * 保证确认单不会泄露内部信息。
 */
import type { QuoteBreakdown, QuotePresentation } from "@contracts/quote";
import type { ConfirmationItem } from "@contracts/quoteConfirmation";

export const INTERNAL_TERMS = [
  "成本", "毛利", "红线", "内部", "利润", "底价", "成本率", "审批阈值", "人天单价",
  "底线", "返点", "提点", "成本价", "利润率",
  "cost", "margin", "profit", "floor price",
];

const FALLBACK_TEXT = "具体口径以双方确认后的书面文件为准。";

/** 去掉含内部核算语义的分句；整句都命中时返回安全兜底。支持中英文不区分大小写。 */
export function sanitizeCustomerText(text: string, fallback = FALLBACK_TEXT): string {
  const clauses = text
    .split(/(?<=[，。；、\n])/)
    .map(clause => clause.trim())
    .filter(Boolean);
  const safe = clauses.filter(clause => {
    const clow = clause.toLowerCase();
    return !INTERNAL_TERMS.some(term => clow.includes(term.toLowerCase()));
  });
  const joined = safe.join("").trim();
  return joined || fallback;
}

export function containsInternalTerm(text: string): string | null {
  const lower = text.toLowerCase();
  return INTERNAL_TERMS.find(term => lower.includes(term.toLowerCase())) ?? null;
}

export type GeneratorInput = {
  quote: { quoteNo: string; title: string; customerName: string; status: string };
  revision: { revisionNo: number; breakdownJson: QuoteBreakdown } | null;
  presentation: QuotePresentation;
  totalText: string;
  priceModeLabel: string;
  validUntil: string | null;
  customerName: string;
};

export type QuoteSignals = {
  mode: "product" | "project";
  hasCustom: boolean;
  hasTraining: boolean;
  hasOutsourcing: boolean;
  hasHardware: boolean;
  hasUnpricedHardware: boolean;
  hasExpenses: boolean;
  mentionsOcr: boolean;
  mentionsSso: boolean;
  mentionsWecom: boolean;
  mentionsGpu: boolean;
  mentionsHa: boolean;
  mentionsData: boolean;
  mentionsOnsite: boolean;
  mentionsTravel: boolean;
  mentionsIntegrations: boolean;
  itemCount: number;
};

const KEYWORD_GROUPS = {
  ocr: ["扫描", "ocr", "纸质", "图片件", "文档导入", "文档解析", "解析器", "word", "pdf 解析"],
  sso: ["ad", "ldap", "sso", "单点登录", "域控", "统一认证", "oauth", "权限体系", "rbac"],
  wecom: ["企业微信", "企微", "微信", "钉钉", "飞书", "公众号", "小程序", "审批流"],
  gpu: ["gpu", "昇腾", "npu", "算力", "推理", "显卡", "加速卡", "显存", "模型部署"],
  ha: ["高可用", "压测", "容灾", "多环境", "等保", "双活", "性能测试", "灾备"],
  data: ["数据清洗", "微调", "评测", "标注", "知识库", "语料", "向量库", "rag"],
  onsite: ["驻场", "现场支持", "进场"],
  travel: ["差旅", "出差", "住宿", "现场实施"],
  integrations: ["对接", "接口", "集成", "联调", "系统打通"],
} as const;

function matches(haystack: string, key: keyof typeof KEYWORD_GROUPS): boolean {
  return KEYWORD_GROUPS[key].some(word => haystack.includes(word));
}

/** 收集报价中对客可见的文本，只用于识别需求特征，不进入输出。 */
export function collectSignalText(input: GeneratorInput, presentation: QuotePresentation): string {
  const parts: string[] = [input.quote.title, presentation.deliveryScope ?? "", presentation.notes ?? "", presentation.paymentTerms ?? ""];
  const config = input.revision?.breakdownJson.config;
  if (config?.mode === "project") {
    for (const item of config.mixedItems ?? []) {
      parts.push(item.name, item.note ?? "");
    }
    for (const phase of config.phases ?? []) {
      parts.push(phase.name, phase.description ?? "");
      for (const line of phase.lines ?? []) parts.push(line.note ?? "");
    }
  }
  for (const line of input.revision?.breakdownJson.lines ?? []) {
    parts.push(line.label, line.explanation ?? "");
  }
  return parts.join(" ").toLowerCase();
}

export function analyzeSignals(input: GeneratorInput, presentation: QuotePresentation): QuoteSignals {
  const breakdown = input.revision?.breakdownJson;
  const config = breakdown?.config;
  const items = config?.mode === "project" ? config.mixedItems ?? [] : [];
  const phases = config?.mode === "project" ? config.phases ?? [] : [];
  const text = collectSignalText(input, presentation);
  const isHardwareLine = (item: (typeof items)[number]) => item.kind === "hardware" || (item.kind === "supply" && item.taxCategory === "hardware_13");
  const unpricedHardware = items.some(item => isHardwareLine(item) && item.priceOverride == null && item.unitPrice == null && (item.extraCost ?? 0) <= 0);
  return {
    mode: config?.mode ?? "product",
    hasCustom: items.some(item => item.kind === "custom") || phases.length > 0,
    hasTraining: items.some(item => item.kind === "training") || text.includes("培训"),
    hasOutsourcing: items.some(item => item.kind === "outsourcing") || matches(text, "onsite"),
    hasHardware: items.some(item => isHardwareLine(item)),
    hasUnpricedHardware: unpricedHardware && items.some(item => isHardwareLine(item)),
    hasExpenses: (config?.mode === "project" ? config.expenses.length : 0) > 0 || items.some(item => (item.extraCost ?? 0) > 0),
    mentionsOcr: matches(text, "ocr"),
    mentionsSso: matches(text, "sso"),
    mentionsWecom: matches(text, "wecom"),
    mentionsGpu: matches(text, "gpu"),
    mentionsHa: matches(text, "ha"),
    mentionsData: matches(text, "data"),
    mentionsOnsite: matches(text, "onsite"),
    mentionsTravel: matches(text, "travel"),
    mentionsIntegrations: matches(text, "integrations"),
    itemCount: breakdown?.lines.length ?? 0,
  };
}

type Draft = Omit<ConfirmationItem, "id" | "source"> & { ruleKey: string };

function draft(ruleKey: string, topic: string, question: string, assumption: string, replyMode: ConfirmationItem["replyMode"], placeholder?: string): Draft {
  return {
    ruleKey,
    topic,
    question: sanitizeCustomerText(question),
    assumption: assumption ? sanitizeCustomerText(assumption) : "",
    replyMode,
    ...(placeholder ? { placeholder } : {}),
  };
}

/** 项目型报价的确认事项。 */
function projectItems(input: GeneratorInput, presentation: QuotePresentation, signals: QuoteSignals): Draft[] {
  const drafts: Draft[] = [];
  const scopeCount = input.revision?.breakdownJson.lines.length ?? 0;

  drafts.push(draft(
    "scope",
    "交付范围",
    `确认单随附报价明细共 ${scopeCount} 项。以上交付内容是否覆盖本次全部需求？如有未列明的功能或数量，请在补充说明中逐条列出。`,
    "本次报价仅包含报价明细已列明的交付内容；未列明部分视为新增需求，双方另行确认范围与价格后追加。",
    "yes_no_note",
  ));

  if (signals.hasCustom) {
    drafts.push(draft(
      "document-input",
      "需求文档与 OCR",
      "项目需处理的业务文档共计多少份、总篇幅约多少页？其中是否包含扫描件或图片件（需要 OCR 文字识别）？",
      "暂按电子文档（PDF / Word / Excel）直接解析；如含扫描件或图片件，需增加 OCR 环节与人工校对确认。",
      "fill_blank",
      "例：文档 200 份，约 3000 页，其中扫描件 50 份需要 OCR",
    ));
  }

  drafts.push(draft(
    "identity",
    signals.mentionsSso ? "权限与 AD/SSO" : "账号与权限",
    signals.mentionsSso
      ? "是否需要与企业现有的 AD / LDAP 或 SSO 单点登录体系对接？账号与组织架构以哪套系统为权威来源？"
      : "系统采用独立账号体系还是与企业统一认证对接？需要区分哪些角色与数据权限？",
    signals.mentionsSso
      ? "暂按独立账号体系交付；若需对接 AD / SSO，联调范围、接口清单与权限映射规则需双方确认后再排期。"
      : "暂按「管理员 / 业务用户」两类角色交付，字段级权限按最小可见原则实现；细化权限矩阵需客户书面确认。",
    "yes_no_note",
  ));

  if (signals.mentionsWecom) {
    drafts.push(draft(
      "wecom",
      "企业微信接入",
      "企业微信接入采用哪种形态（自建应用 / 第三方应用 / 机器人推送）？消息推送是否需要走客户内部的审批与合规流程，审批周期多久？",
      "暂按自建应用 + 消息推送方式交付；客户侧管理后台的应用创建、可信域名配置与审批由客户方完成，我方提供配置清单。",
      "yes_no_note",
    ));
  } else if (signals.mentionsIntegrations) {
    drafts.push(draft(
      "integrations",
      "第三方系统对接",
      "需要对接的第三方系统清单、接口文档与对方责任人是否已确定？联调窗口安排在什么阶段？",
      "暂按需求中已列明的系统对接；每新增一个外部系统，接口梳理与联调工作量需单独确认。",
      "yes_no_note",
    ));
  }

  if (signals.hasCustom || signals.mentionsGpu) {
    drafts.push(draft(
      "environment",
      "服务器与运行环境",
      "部署环境的服务器规格（CPU / 内存 / 磁盘）、操作系统版本、网络策略（是否可出公网、是否隔离区）是否已确定？由客户提供还是代采？",
      "暂按客户自备服务器、可访问公网的标准 Linux 环境估算；如为离线隔离机房或由我方代采硬件，交付周期与实施方式需重新确认。",
      "yes_no_note",
    ));
  }

  if (signals.mentionsGpu || signals.hasHardware) {
    drafts.push(draft(
      "gpu",
      "算力与 GPU 推理",
      "推理是否使用 GPU？显卡型号、数量与驱动/CUDA 版本是否已确定？是否包含国产加速卡（如昇腾）适配？",
      "暂按标准 NVIDIA GPU 环境部署；国产异构加速卡的算子精度与框架适配需额外验证周期，须在确认后才计入交付承诺。",
      "yes_no_note",
    ));
  }

  drafts.push(draft(
    "nonfunctional",
    "性能、高可用与多环境",
    signals.mentionsHa
      ? "性能压测目标（并发量 / 响应时间）、高可用与容灾方案、需要交付的环境数量（开发 / 测试 / 生产）分别是多少？"
      : "本次报价是否包含性能压测、高可用容灾与多环境（开发 / 测试 / 生产）交付？如未包含，是否需要另作可选项报价？",
    signals.mentionsHa
      ? "暂按单环境部署 + 功能验收；压测指标、容灾等级与多环境部署需客户给出明确指标后才能承诺。"
      : "本次报价暂不含性能压测、等保测评、容灾与多环境部署，均作为可选项单独报价，避免验收阶段范围蔓延。",
    "yes_no_note",
  ));

  if (signals.hasCustom) {
    drafts.push(draft(
      "data-prep",
      "数据准备与知识库",
      signals.mentionsData
        ? "训练 / 评测 / 知识库语料由客户提供还是我方整理？数据量级、清洗标准与标注责任人如何约定？"
        : "是否包含数据清洗与知识库构建？原始数据由哪方提供，数据质量由哪方保证？",
      "暂按客户提供已脱敏、格式规范的原始数据，我方负责接入与清洗规则实现；数据量与质量不达标导致的返工需另行评估。",
      "yes_no_note",
    ));
  }

  drafts.push(draft(
    "training",
    signals.hasTraining
      ? "培训"
      : "培训与交接",
    signals.hasTraining
      ? "培训的场次、每场人数、培训形式（线上 / 现场）与地点如何安排？是否需要面向管理层的汇报场次？"
      : "是否需要提供用户培训与运维交接？如需要，请明确场次、人数与形式，我方据此补充报价。",
    signals.hasTraining
      ? "暂按 1 场线上培训（不超过 20 人）+ 交付文档交接估算；增加场次或改为现场培训时差旅与工作量另行确认。"
      : "本次报价暂不含培训与运维交接；如需补充，按 1 场线上培训 + 文档交接为基准另行报价。",
    "yes_no_note",
  ));

  drafts.push(draft(
    "timeline",
    "交付周期与里程碑",
    presentation.deliveryScope
      ? `报价约定的交付范围为「${presentation.deliveryScope}」。请确认期望上线时间与关键里程碑节点（如需求确认、初版验收、上线）的具体日期。`
      : "请确认期望上线时间与关键里程碑节点（需求确认、初版验收、上线）的具体日期；客户侧配合资源（业务人员、接口人）能否按节点到位？",
    "暂以双方书面确认的排期为准；客户侧资源延误、需求变更或环境未就绪导致的延期不计入我方交付承诺。",
    "fill_blank",
    "例：需求确认 3 月 1 日，初版验收 4 月 10 日，上线 4 月 30 日",
  ));

  drafts.push(draft(
    "acceptance",
    "验收标准",
    "验收标准是否以本报价范围与随附功能清单为准？是否需要第三方测评、等保或客户内部审计？验收周期约定为几个工作日？",
    "暂按「功能清单逐项走查 + 书面确认」验收，客户在收到交付物后 10 个工作日内完成验收；第三方测评与等保测评不在本次范围内。",
    "yes_no_note",
  ));

  if (signals.hasHardware) {
    drafts.push(draft(
      "hardware-amount",
      "硬件代采金额",
      signals.hasUnpricedHardware
        ? "报价中硬件代采条目金额尚未确定，请提供硬件的具体型号、数量与含税单价（或预算上限），以便按实际价格确认订单。"
        : "硬件代采的型号、数量与含税金额是否与报价明细一致？下单时点与到货周期如何约定？",
      "硬件按报价明细所列型号与金额代采，价格随行就市；如遇涨价需客户书面确认后再下单。硬件质保按原厂政策执行。",
      signals.hasUnpricedHardware ? "fill_blank" : "yes_no_note",
      signals.hasUnpricedHardware ? "例：GPU 服务器 2 台，含税单价 12 万元" : undefined,
    ));
  }

  if (signals.hasExpenses || signals.hasOutsourcing || signals.mentionsTravel) {
    drafts.push(draft(
      "travel-onsite",
      "驻场与差旅",
      "驻场或现场实施的地点、人数、周期如何安排？差旅与住宿是据实报销还是包含在报价中？",
      "差旅与住宿按实际发生据实结算（限高铁二等座与经济舱、住宿按客户所在地标准）；驻场周期超出约定部分另行确认。",
      "yes_no_note",
    ));
  }

  drafts.push(draft(
    "ip",
    "知识产权与源码",
    "交付物的知识产权归属、源代码与模型资产的交付范围如何约定？是否要求源码托管或代码审计？",
    "暂按客户获得交付物的使用权、我方保留底层框架与通用组件的知识产权；定制部分源码按合同约定交付，不含第三方许可组件源码。",
    "yes_no_note",
  ));

  return drafts;
}

/** 产品型报价的确认事项。 */
function productItems(input: GeneratorInput): Draft[] {
  const config = input.revision?.breakdownJson.config;
  const details = config?.mode === "product"
    ? `席位 ${config.seats} 个、存储 ${config.storageGb} GB、可管理项目 ${config.projects} 个、服务期 ${config.termMonths} 个月`
    : "报价明细所列配置";
  return [
    draft(
      "product-scope",
      "配置与用量",
      `报价包含「${details}」。请确认数量与实际使用计划是否一致，超出部分按价目表单价据实结算是否可以接受？`,
      "超出已购席位、存储或项目数量的部分，按当前价目表单价据实结算。",
      "yes_no_note",
    ),
    draft(
      "deployment",
      "部署与账号",
      "交付形态为公有云 SaaS 还是私有化部署？私有化时服务器规格、操作系统与网络策略由客户提供吗？账号是否需要与 AD / SSO 打通？",
      "暂按客户自备环境私有化部署，账号采用系统内置账号体系；AD / SSO 打通作为可选项单独报价。",
      "yes_no_note",
    ),
    draft(
      "service-terms",
      "服务期与升级",
      "服务期内是否包含版本升级与远程支持？响应时效与升级窗口如何约定？",
      "服务期内包含常规版本升级与工作时间远程支持，重大版本升级需双方约定窗口。",
      "yes_no_note",
    ),
    draft(
      "training-product",
      "培训与上手",
      "是否需要提供管理员培训或上手辅导？场次、人数与形式如何安排？",
      "暂按 1 场线上管理员培训（不超过 20 人）估算，现场培训另行确认。",
      "fill_blank",
      "例：线上培训 2 场，每场 15 人",
    ),
    draft(
      "acceptance-product",
      "验收与开通",
      "开通 / 部署完成后的验收标准与验收周期如何约定？是否需要签署验收单？",
      "暂按开通后可正常登录并使用报价所列功能即为验收通过，客户在 10 个工作日内签署验收确认。",
      "yes_no_note",
    ),
  ];
}

/** 两类报价共用的事项：报价口径、有效期、合同主体。 */
function commonItems(input: GeneratorInput, presentation: QuotePresentation): Draft[] {
  const drafts: Draft[] = [];
  drafts.push(draft(
    "pricing-terms",
    "报价口径与有效期",
    `报价金额为${input.priceModeLabel}合计 ${input.totalText}${input.validUntil ? `，有效期至 ${input.validUntil}` : ""}。请确认金额口径（含税 / 未税）与有效期是否正确，逾期是否需要重新核价。`,
    input.validUntil
      ? "价格在有效期内有效；超出有效期后按当时价目表重新核价。"
      : "价格有效期尚未填写，请客户确认可接受的报价有效期。",
    "yes_no_note",
  ));
  drafts.push(draft(
    "payment",
    "付款与开票",
    "付款方式与节点（预付 / 里程碑 / 验收后）、开票类型（增值税专用发票 / 普通发票）与税率是否有内部要求？",
    presentation.paymentTerms
      ? presentation.paymentTerms
      : "暂按合同签署后预付款、验收后付尾款的方式；发票类型以客户要求为准，税率按国家规定执行。",
    "yes_no_note",
  ));
  drafts.push(draft(
    "contract",
    "合同主体与签署",
    `本合同甲方是否即为「${input.customerName}」？乙方为神州数码集团 · 神州鲲泰 · FDE 技术交付中心。签署方式为纸质盖章还是电子签章？`,
    "以双方盖章（或电子签章）的合同文本为准；合同主体、收款账户与开票信息以客户书面提供为准。",
    "yes_no_note",
  ));
  return drafts;
}

export function generateConfirmationItems(input: GeneratorInput, presentation: QuotePresentation): ConfirmationItem[] {
  const signals = analyzeSignals(input, presentation);
  const drafts = signals.mode === "project"
    ? projectItems(input, presentation, signals)
    : productItems(input);
  const all = [...drafts, ...commonItems(input, presentation)];
  const seen = new Set<string>();
  const items: ConfirmationItem[] = [];
  all.forEach(entry => {
    if (seen.has(entry.ruleKey)) return;
    seen.add(entry.ruleKey);
    items.push({
      id: `ci-${entry.ruleKey}`,
      ruleKey: entry.ruleKey,
      topic: entry.topic,
      question: entry.question,
      assumption: entry.assumption,
      replyMode: entry.replyMode,
      ...(entry.placeholder ? { placeholder: entry.placeholder } : {}),
      source: "auto",
    } as ConfirmationItem);
  });
  return items;
}
