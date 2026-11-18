import { describe, expect, it } from "vitest";
import {
  ChangeContractStatusInputSchema,
  ContractClausesSchema,
  ContractContentSchema,
  ContractStatusSchema,
  CONTRACT_STATUS_LABELS,
  CONTRACT_STATUS_TRANSITIONS,
  CreateContractFromQuoteInputSchema,
  LegacyContractContentSchema,
  ListContractsInputSchema,
  QuoteContractDocumentSchema,
  UpdateContractDraftInputSchema,
} from "./quoteContract";

const CLAUSES = {
  purchaseService: "按采购订单约定采购与交付",
  serviceTerm: "1. 服务期限：本合同项下服务期限为 2026-12-01 起至 2027-11-30 止。",
  payment: "电汇支付，具体节点以采购订单为准",
  acceptance: "服务后 3 日内完成验收",
  intellectualProperty: "产品知识产权归乙方",
  confidentialityCompliance: "双方保密并遵守合规要求",
  liability: "逾期付款按千分之一计违约金",
  forceMajeure: "不可抗力与 AI 结果免责",
  disputeResolution: "向合同签订地有管辖权法院起诉",
  effectiveness: "双方盖章之日起生效",
  otherTerms: "案例宣传授权、责任上限与份数约定",
};

const CONTENT = {
  background: "甲方拟建设 AI 智能体平台，乙方提供部署、运维与邮件处理服务",
  clauses: CLAUSES,
  meta: {
    serviceStart: "2026-12-01",
    serviceEnd: "2027-11-30",
    invoiceTaxRate: "服务 6% / 硬件 13%",
    signingPlace: "北京市海淀区",
    copies: "肆",
    customerContactText: "张三 · 13800000000 · zhangsan@example.com",
    customerAddress: "北京市朝阳区某某路 1 号",
  },
  acceptance: { resultText: "合格 / 不合格（需说明）：", remark: "" },
};

const PURCHASE_ORDER = {
  annualLines: [
    {
      key: "a1", group: "annual", productType: "硬件产品", label: "推理服务器",
      quantityText: "2", unitText: "台", unitPriceText: "¥120,000.00",
      totalText: "¥240,000.00", taxRateText: "13%", remark: "8 卡 GPU 服务器",
    },
  ],
  customLines: [
    {
      key: "c1", group: "custom", productType: "定制化服务", label: "Agent 部署与运维",
      quantityText: "40", unitText: "人天", unitPriceText: "¥2,400.00",
      totalText: "¥96,000.00", taxRateText: "6%", remark: "部署、运维与邮件处理",
    },
  ],
  annualTotals: {
    taxRateText: "13%", excludingTaxText: "¥240,000.00", taxText: "¥31,200.00", includingTaxText: "¥271,200.00",
  },
  customTotals: {
    taxRateText: "6%", excludingTaxText: "¥96,000.00", taxText: "¥5,760.00", includingTaxText: "¥101,760.00",
  },
  deliveryText: "软件及无实物交付方式为指定邮箱交付。",
};

const ACCEPTANCE = {
  contractName: "AI 智能体平台（报价单 QT-20261116-0001）",
  contractNo: "CT-20261116-0001",
  serviceProduct: "硬件产品、定制化服务",
  serviceContent: "推理服务器（2 台）；Agent 部署与运维（40 人天）",
  resultText: "合格 / 不合格（需说明）：",
  remark: "",
};

describe("quoteContract 契约", () => {
  it("状态枚举与标签齐全", () => {
    for (const status of ["draft", "finalized", "signed", "void"] as const) {
      expect(ContractStatusSchema.parse(status)).toBe(status);
      expect(CONTRACT_STATUS_LABELS[status]).toBeTruthy();
    }
    expect(ContractStatusSchema.safeParse("unknown").success).toBe(false);
  });

  it("状态机：draft 只能到 finalized/void；signed/void 终态", () => {
    expect(CONTRACT_STATUS_TRANSITIONS.draft).toEqual(["finalized", "void"]);
    expect(CONTRACT_STATUS_TRANSITIONS.finalized).toEqual(["signed", "draft", "void"]);
    expect(CONTRACT_STATUS_TRANSITIONS.signed).toEqual([]);
    expect(CONTRACT_STATUS_TRANSITIONS.void).toEqual([]);
  });

  it("11 章条款字段必填且有长度上限", () => {
    expect(ContractClausesSchema.parse(CLAUSES)).toEqual(CLAUSES);
    expect(ContractClausesSchema.safeParse({ ...CLAUSES, payment: "" }).success).toBe(false);
    expect(ContractClausesSchema.safeParse({ ...CLAUSES, otherTerms: "x".repeat(8001) }).success).toBe(false);
  });

  it("合同正文 schema（v2）校验：背景/条款/业务信息/验收结论", () => {
    expect(ContractContentSchema.parse(CONTENT)).toEqual(CONTENT);
    expect(ContractContentSchema.safeParse({ ...CONTENT, background: "" }).success).toBe(false);
    // 旧版 7 字段正文由服务层按语义迁移，不再满足 v2 契约（不会静默丢失）
    expect(LegacyContractContentSchema.safeParse({
      background: "背景",
      template: {
        paymentTerms: "a", deliveryAcceptance: "b", intellectualProperty: "c",
        confidentiality: "d", warranty: "e", liability: "f", disputeResolution: "g",
      },
    }).success).toBe(true);
  });

  it("输入 schema 边界", () => {
    expect(CreateContractFromQuoteInputSchema.safeParse({ quoteId: 1 }).success).toBe(true);
    expect(CreateContractFromQuoteInputSchema.safeParse({ quoteId: 0 }).success).toBe(false);
    expect(UpdateContractDraftInputSchema.safeParse({ contractId: 1, content: {} }).success).toBe(false);
    expect(ChangeContractStatusInputSchema.safeParse({ contractId: 1, status: "draft", editToken: "a".repeat(64) }).success).toBe(true);
    expect(ChangeContractStatusInputSchema.safeParse({ contractId: 1, status: "bogus" }).success).toBe(false);
    const list = ListContractsInputSchema.parse({});
    expect(list.limit).toBe(30);
    expect(ListContractsInputSchema.safeParse({ limit: 0 }).success).toBe(false);
  });

  it("完整文档 schema：主合同 11 章 + 附件一采购订单 + 附件二验收报告", () => {
    const doc = {
      id: 1,
      contractNo: "CT-20261116-0001",
      quoteId: 10,
      quoteNo: "QT-20261116-0001",
      revisionNo: 3,
      title: "AI 智能体平台项目",
      customerName: "某某公司",
      status: "draft",
      statusLabel: "草稿",
      statusNote: null,
      ownerName: "张三",
      issuedOn: "2026 年 11 月 16 日",
      validUntil: "2026-12-16",
      customer: { name: "某某公司", contactName: null, contactPhone: null, contactEmail: null, address: null },
      vendor: {
        name: "乙方公司", contactName: null, contactPhone: null, contactEmail: null,
        address: "北京市海淀区上地九街 9 号", taxNo: "", bankName: "招商银行", bankAccount: "110915322310301", bankCode: "308100005086",
      },
      modeLabel: "项目型交付报价",
      priceModeLabel: "未税单价 + 增值税",
      lines: [
        { key: "l1", label: "定制开发", workload: "1 套交付模块", amountText: "¥100,000.00", explanation: "按模块交付" },
      ],
      amounts: {
        subtotalText: "¥336,000.00", discountText: "无", taxText: "¥36,960.00",
        totalText: "¥372,960.00", totalChinese: "叁拾柒万贰仟玖佰陆拾元整", currency: "CNY",
      },
      deliveryText: "详见交付物清单",
      purchaseOrder: PURCHASE_ORDER,
      acceptance: ACCEPTANCE,
      content: CONTENT,
      editable: true,
      updatedAt: new Date().toISOString(),
    };
    expect(QuoteContractDocumentSchema.parse(doc)).toBeTruthy();
    // 手工新增项无备注时 explanation 为空串，不应阻断整份合同（否则 tRPC 输出校验报 Output validation failed）。
    expect(
      QuoteContractDocumentSchema.safeParse({
        ...doc,
        lines: [{ ...doc.lines[0], explanation: "" }],
      }).success,
    ).toBe(true);
    // 状态不是合法枚举时拒绝
    expect(QuoteContractDocumentSchema.safeParse({ ...doc, status: "oops" }).success).toBe(false);
    // 缺少采购订单时拒绝
    expect(QuoteContractDocumentSchema.safeParse({ ...doc, purchaseOrder: undefined }).success).toBe(false);
  });
});
