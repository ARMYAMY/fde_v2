/**
 * 一键复制文本：IM 精简版 / 邮件正文版。
 * 只使用确认单里的对客字段；不引用内部说明、成本、毛利、审批阈值。
 */
import {
  CONFIRMATION_REPLY_MODE_LABELS,
  type ConfirmationCopyKind,
  type QuoteConfirmationDocument,
} from "@contracts/quoteConfirmation";
import { VENDOR_FOOTER } from "./quoteConfirmationService";

type Doc = Pick<
  QuoteConfirmationDocument,
  "quoteNo" | "title" | "customerName" | "ownerName" | "summary" | "items" | "replyDeadline" | "vendor" | "issuedOn"
>;

function numberedQuestions(doc: Doc): string[] {
  return doc.items.map((item, index) => `${index + 1}. 【${item.topic}】${item.question}`);
}

function contactLine(doc: Doc): string {
  const contacts = [doc.vendor.contactName, doc.vendor.contactPhone, doc.vendor.contactEmail].filter(Boolean);
  return contacts.length ? `联系人：${contacts.join(" · ")}` : `联系人：${doc.ownerName}`;
}

export function buildImText(doc: Doc): string {
  const lines: string[] = [
    `【客户需求与报价确认单】${doc.title}`,
    `${doc.customerName} 您好：`,
    "",
    `报价单号 ${doc.quoteNo}（版本 v${doc.summary.revisionNo}）`,
    `报价合计 ${doc.summary.totalText}（${doc.summary.priceModeLabel}）`,
    `报价有效期 ${doc.summary.validUntil ?? "待确认"}`,
    `工作量口径 ${doc.summary.workloadText}`,
    "",
    `为保障后续签约与交付口径一致，以下 ${doc.items.length} 项需要您确认：`,
    ...numberedQuestions(doc),
    "",
    `请于 ${doc.replyDeadline} 前回复本消息（可直接逐条回复「同意 / 修改：…」）。`,
    "确认后我们按此版本进入合同与排期。",
    contactLine(doc),
    VENDOR_FOOTER,
  ];
  return lines.join("\n");
}

export function buildEmailText(doc: Doc): string {
  const lines: string[] = [
    `${doc.customerName} 您好：`,
    "",
    `附件为本次《客户需求与报价确认单》，对应报价单号 ${doc.quoteNo}（版本 v${doc.summary.revisionNo}，出具日期 ${doc.issuedOn}）。`,
    "",
    "一、报价摘要",
    `· 报价合计：${doc.summary.totalText}（${doc.summary.priceModeLabel}，币种 CNY）`,
    `· 未税小计：${doc.summary.subtotalText}；折扣：${doc.summary.discountText}；增值税：${doc.summary.taxText}`,
    `· 金额大写：${doc.summary.totalChinese || "-"}`,
    `· 工作量口径：${doc.summary.workloadText}`,
    `· 交付范围：${doc.summary.deliveryText}`,
    `· 报价有效期：${doc.summary.validUntil ?? "待双方确认"}`,
    `· 价目表版本：v${doc.summary.priceBookVersion}`,
    "",
    "二、需要贵方确认的事项",
  ];
  doc.items.forEach((item, index) => {
    lines.push(`${index + 1}. 【${item.topic}】${item.question}`);
    if (item.assumption) lines.push(`   我方默认假设：${item.assumption}`);
    lines.push(`   贵方回复：${CONFIRMATION_REPLY_MODE_LABELS[item.replyMode]}${item.placeholder ? `（${item.placeholder}）` : ""}`);
  });
  lines.push(
    "",
    "三、回复方式与期限",
    `请于 ${doc.replyDeadline} 前回复本邮件或附件中的确认单：对每一项标注「同意」或「修改并提出具体意见」。`,
    "逾期未回复或确认内容与报价范围不一致时，我们会按最新口径重新出具报价。",
    "",
    "四、联系方式",
    contactLine(doc),
    `报价负责人：${doc.ownerName}`,
    "",
    VENDOR_FOOTER,
    "本邮件与附件由报价系统按当前报价版本生成，金额以附件确认单及正式合同为准。",
  );
  return lines.join("\n");
}

export function buildCopyText(doc: Doc, kind: ConfirmationCopyKind): string {
  return kind === "im" ? buildImText(doc) : buildEmailText(doc);
}

export function defaultMailSubject(doc: Doc): string {
  return `${doc.customerName}｜客户需求与报价确认单（${doc.quoteNo} v${doc.summary.revisionNo}）`;
}
