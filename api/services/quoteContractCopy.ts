/**
 * 合同正文一键复制纯文本：对客口径，与确认单复制文本同一实践。
 * 只使用合同对客字段；不引用内部说明、成本、毛利、审批阈值。
 * 结构对齐《服务销售合同》：主合同 11 章 + 附件一采购订单 + 附件二验收报告。
 */
import type { QuoteContractDocument } from "@contracts/quoteContract";

function partyLine(label: string, party: QuoteContractDocument["customer"]): string[] {
  return [
    `${label}：${party.name}`,
    `联系人：${party.contactName || "以签署页授权代表为准"}${party.contactPhone ? `  电话：${party.contactPhone}` : ""}${party.contactEmail ? `  邮箱：${party.contactEmail}` : ""}`,
    `联系地址：${party.address || "以双方书面确认的地址为准"}`,
  ];
}

export function buildContractPlainText(doc: QuoteContractDocument): string {
  const meta = doc.content.meta;
  const clauses = doc.content.clauses;
  const po = doc.purchaseOrder;
  const lines: string[] = [
    "【服务销售合同】",
    `合同编号 ${doc.contractNo}（依据报价 ${doc.quoteNo} v${doc.revisionNo}）`,
    "",
    ...partyLine("甲方", doc.customer).slice(0, 1),
    `联系人：${meta.customerContactText || "以签署页授权代表为准"}`,
    `联系地址：${meta.customerAddress || doc.customer.address || "以双方书面确认的地址为准"}`,
    ...partyLine("乙方", doc.vendor),
    "",
    doc.content.background,
    "",
    "一、采购及服务内容",
    clauses.purchaseService,
    "",
    "二、服务期限及相关信息",
    clauses.serviceTerm,
    `2. 服务联系人：甲方指定：${doc.customer.contactName || "以签署页授权代表为准"}；乙方指定：${doc.vendor.contactName || "以签署页授权代表为准"}。`,
    "",
    "三、价款及支付",
    clauses.payment,
    `收款账户：${doc.vendor.name} / ${doc.vendor.bankName || "—"} / ${doc.vendor.bankAccount || "—"} / 行号 ${doc.vendor.bankCode || "—"}；发票税率：${meta.invoiceTaxRate || "以采购订单约定为准"}。`,
    "",
    "四、服务验收与异议",
    clauses.acceptance,
    "",
    "五、所有权和知识产权",
    clauses.intellectualProperty,
    "",
    "六、保密及合规要求",
    clauses.confidentialityCompliance,
    "",
    "七、违约责任",
    clauses.liability,
    "",
    "八、免责条款",
    clauses.forceMajeure,
    "",
    "九、争议解决方式",
    clauses.disputeResolution,
    "",
    "十、合同的生效和变更",
    clauses.effectiveness,
    "",
    "十一、其他约定",
    clauses.otherTerms,
    `合同签订地：${meta.signingPlace || "以双方签署为准"}。本合同一式${meta.copies || "肆"}份，双方各持贰份，具有同等效力。`,
    "",
    "附件一 · 采购订单",
    "产品明细（年度订阅类）",
    ...(po.annualLines.length
      ? po.annualLines.map((line, index) =>
          `${index + 1}. [${line.productType}] ${line.label}  ${line.quantityText}${line.unitText} × ${line.unitPriceText} = ${line.totalText}（税率 ${line.taxRateText}）${line.remark ? `；${line.remark}` : ""}`,
        )
      : ["（本采购订单不包含年度订阅类产品）"]),
    `税率：${po.annualTotals.taxRateText}；每年总价（未税）：${po.annualTotals.excludingTaxText}；每年总价（含税）：${po.annualTotals.includingTaxText}；年合计（未税）：${po.annualTotals.excludingTaxText}；年合计（含税）：${po.annualTotals.includingTaxText}。`,
    "",
    "定制化服务（按人天）",
    ...(po.customLines.length
      ? po.customLines.map((line, index) => `${index + 1}. ${line.label}  ${line.quantityText} 人天 × ${line.unitPriceText} = ${line.totalText}（税率 ${line.taxRateText}）`)
      : ["（本采购订单不包含定制化服务）"]),
    `总价（未税）：${po.customTotals.excludingTaxText}；税率：${po.customTotals.taxRateText}；总价（含税）：${po.customTotals.includingTaxText}。`,
    "",
    "交付地点及信息",
    po.deliveryText,
    "本采购订单一式二份，双方各执一份，具有同等法律效力；本订单与主协议约定不一致的，以本订单约定为准。",
    "",
    "附件二 · 验收报告",
    `合同名称：${doc.acceptance.contractName}`,
    `合同编号：${doc.acceptance.contractNo}`,
    `服务产品：${doc.acceptance.serviceProduct}`,
    `服务内容：${doc.acceptance.serviceContent}`,
    `验收结果：${doc.acceptance.resultText}${doc.acceptance.remark ? `\n${doc.acceptance.remark}` : ""}`,
    "",
    "本合同依据报价系统生成的报价单内容，最终以双方签署文本为准。",
  ];
  return lines.join("\n");
}
