import { describe, expect, it } from "vitest";
import {
  ChangeContractStatusInputSchema,
  ContractContentSchema,
  ContractStatusSchema,
  ContractTemplateSchema,
  CONTRACT_STATUS_LABELS,
  CONTRACT_STATUS_TRANSITIONS,
  CreateContractFromQuoteInputSchema,
  ListContractsInputSchema,
  QuoteContractDocumentSchema,
  UpdateContractDraftInputSchema,
} from "./quoteContract";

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

  it("条款模板字段必填且有长度上限", () => {
    const template = {
      paymentTerms: "签订后 5 个工作日内支付 30% 预付款",
      deliveryAcceptance: "分阶段交付，验收以双方确认的交付物清单为准",
      intellectualProperty: "定制开发成果知识产权归甲方所有",
      confidentiality: "双方对合作中知悉的商业秘密保密 3 年",
      warranty: "质保期 12 个月",
      liability: "违约金上限为合同总价 10%",
      disputeResolution: "协商不成提交北京仲裁委员会仲裁",
    };
    expect(ContractTemplateSchema.parse(template)).toEqual(template);
    expect(ContractTemplateSchema.safeParse({ ...template, paymentTerms: "" }).success).toBe(false);
    expect(ContractTemplateSchema.safeParse({ ...template, warranty: "x".repeat(4001) }).success).toBe(false);
  });

  it("合同正文 schema 校验", () => {
    const content = {
      background: "甲方拟建设 AI 智能体平台，乙方提供软硬件一体交付服务",
      template: {
        paymentTerms: "a", deliveryAcceptance: "b", intellectualProperty: "c",
        confidentiality: "d", warranty: "e", liability: "f", disputeResolution: "g",
      },
    };
    expect(ContractContentSchema.parse(content)).toEqual(content);
    expect(ContractContentSchema.safeParse({ ...content, background: "" }).success).toBe(false);
  });

  it("输入 schema 边界", () => {
    expect(CreateContractFromQuoteInputSchema.safeParse({ quoteId: 1 }).success).toBe(true);
    expect(CreateContractFromQuoteInputSchema.safeParse({ quoteId: 0 }).success).toBe(false);
    expect(UpdateContractDraftInputSchema.safeParse({ contractId: 1, content: {} }).success).toBe(false);
    expect(ChangeContractStatusInputSchema.safeParse({ contractId: 1, status: "draft" }).success).toBe(true);
    expect(ChangeContractStatusInputSchema.safeParse({ contractId: 1, status: "bogus" }).success).toBe(false);
    const list = ListContractsInputSchema.parse({});
    expect(list.limit).toBe(30);
    expect(ListContractsInputSchema.safeParse({ limit: 0 }).success).toBe(false);
  });

  it("完整文档 schema：可解析最小合法文档", () => {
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
      customer: { name: "某某公司", contactName: null, contactPhone: null, contactEmail: null },
      vendor: { name: "乙方公司", contactName: null, contactPhone: null, contactEmail: null },
      modeLabel: "项目型交付报价",
      priceModeLabel: "未税单价 + 增值税",
      lines: [
        { key: "l1", label: "定制开发", workload: "1 套交付模块", amountText: "¥100,000.00", explanation: "按模块交付" },
      ],
      amounts: {
        subtotalText: "¥100,000.00", discountText: "无", taxText: "¥6,000.00",
        totalText: "¥106,000.00", totalChinese: "壹拾万零陆仟元整", currency: "CNY",
      },
      deliveryText: "详见交付物清单",
      content: {
        background: "背景",
        template: {
          paymentTerms: "a", deliveryAcceptance: "b", intellectualProperty: "c",
          confidentiality: "d", warranty: "e", liability: "f", disputeResolution: "g",
        },
      },
      editable: true,
      updatedAt: new Date().toISOString(),
    };
    expect(QuoteContractDocumentSchema.parse(doc)).toBeTruthy();
    // 状态不是合法枚举时拒绝
    expect(QuoteContractDocumentSchema.safeParse({ ...doc, status: "oops" }).success).toBe(false);
  });
});
