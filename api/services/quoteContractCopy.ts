/**
 * 合同正文一键复制纯文本：对客口径，与确认单复制文本同一实践。
 * 只使用合同对客字段；不引用内部说明、成本、毛利、审批阈值。
 */
import type { QuoteContractDocument } from "@contracts/quoteContract";

export function buildContractPlainText(doc: QuoteContractDocument): string {
  const lines: string[] = [
    `【技术开发与服务合同（初稿）】${doc.title}`,
    `合同编号 ${doc.contractNo}（依据报价 ${doc.quoteNo} v${doc.revisionNo}）`,
    "",
    `甲方：${doc.customer.name}`,
    `乙方：${doc.vendor.name}`,
    "",
    "一、项目背景",
    doc.content.background,
    "",
    "二、服务 / 货物范围",
    ...doc.lines.map((line, index) => `${index + 1}. ${line.label}（${line.workload}）${line.amountText}`),
    "",
    "三、合同价款",
    `· 计价口径：${doc.priceModeLabel}`,
    `· 未税小计：${doc.amounts.subtotalText}；折扣：${doc.amounts.discountText}；增值税：${doc.amounts.taxText}`,
    `· 价税合计：${doc.amounts.totalText}（大写：${doc.amounts.totalChinese || "-"}）`,
    `· 报价有效期：${doc.validUntil ?? "以报价单约定为准"}`,
    "",
    "四、交付物清单与交付验收方式",
    doc.content.template.deliveryAcceptance,
    "",
    "五、付款方式与节点",
    doc.content.template.paymentTerms,
    "",
    "六、知识产权",
    doc.content.template.intellectualProperty,
    "",
    "七、保密条款",
    doc.content.template.confidentiality,
    "",
    "八、质保与售后",
    doc.content.template.warranty,
    "",
    "九、违约责任",
    doc.content.template.liability,
    "",
    "十、争议解决",
    doc.content.template.disputeResolution,
    "",
    "本合同初稿由报价系统生成，最终以双方签署文本为准。",
  ];
  return lines.join("\n");
}
