import { describe, expect, it } from "vitest";
import { buildConfirmationDocx } from "./quoteConfirmationDocx";
import { readZipEntries } from "../lib/minizip";
import { buildPdf, extractPdfText, type PdfPage } from "../lib/minipdf";
import type { QuoteConfirmationDocument } from "@contracts/quoteConfirmation";

function doc(): QuoteConfirmationDocument {
  const items = Array.from({ length: 14 }, (_, index) => ({
    id: `ci-${index}`,
    ruleKey: `r${index}`,
    topic: `事项${index + 1}`,
    question: `第 ${index + 1} 个需要客户确认的问题，包含较长的中文描述以验证自动换行与跨页表头。`,
    assumption: index % 2 === 0 ? `默认假设 ${index + 1}：按标准环境交付，不含额外内容。` : "",
    replyMode: (index % 3 === 0 ? "fill_blank" : "yes_no_note") as "fill_blank" | "yes_no_note",
    ...(index % 3 === 0 ? { placeholder: "例：请在此填写" } : {}),
    source: "auto" as const,
  }));
  return {
    quoteId: 1,
    quoteNo: "QT20261116001",
    title: "某客户大模型平台项目",
    customerName: "某客户",
    status: "draft",
    statusLabel: "草稿",
    ownerName: "李四",
    issuedOn: "2026 年 11 月 16 日",
    generatedAt: "2026-11-16T00:00:00.000Z",
    replyDeadline: "2026 年 11 月 23 日",
    replyDeadlineDays: 7,
    customer: { name: "某客户", contactName: null, contactPhone: null, contactEmail: null },
    vendor: { name: "神州数码集团 · 神州鲲泰 · FDE 技术交付中心", contactName: "张三", contactPhone: "13800000000", contactEmail: "zhang@example.com" },
    summary: {
      mode: "project", modeLabel: "项目型交付报价", priceModeLabel: "含税", revisionNo: 3, priceBookVersion: 1,
      subtotalText: "¥1,000.00", discountText: "无", taxText: "¥60.00", totalText: "¥1,060.00",
      totalChinese: "壹仟零陆拾元整", currency: "CNY", validUntil: "2026-12-31",
      workloadText: "有效工作量 42 人天", deliveryText: "按报价明细交付", lineCount: 14,
      highlights: ["大模型推理平台"],
    },
    items,
    itemsEdited: false,
    savedAt: null,
  };
}

const INTERNAL_WORDS = ["成本", "毛利", "红线", "内部", "利润", "底价", "审批阈值"];

function assertNoInternal(text: string) {
  for (const word of INTERNAL_WORDS) expect(text.includes(word), `出现内部词：${word}`).toBe(false);
}

describe("confirmation docx", () => {
  const buffer = buildConfirmationDocx(doc());
  const entries = readZipEntries(buffer);
  const names = entries.map(entry => entry.name);
  const documentXml = entries.find(entry => entry.name === "word/document.xml")?.data.toString("utf8") ?? "";
  const footerXml = entries.find(entry => entry.name === "word/footer1.xml")?.data.toString("utf8") ?? "";
  const coreXml = entries.find(entry => entry.name === "docProps/core.xml")?.data.toString("utf8") ?? "";
  const allXml = entries.map(entry => entry.data.toString("utf8")).join("\n");

  it("produces a valid OOXML zip package", () => {
    expect(buffer.subarray(0, 2).toString("latin1")).toBe("PK");
    for (const required of [
      "[Content_Types].xml",
      "_rels/.rels",
      "word/document.xml",
      "word/styles.xml",
      "word/footer1.xml",
      "word/_rels/document.xml.rels",
      "docProps/core.xml",
    ]) expect(names).toContain(required);
    expect(documentXml).toMatch(/<w:document[ >]/);
    expect(documentXml).toContain("</w:document>");
  });

  it("contains title, sheet number, summary and signature sections", () => {
    expect(documentXml).toContain("客户需求与报价确认单");
    expect(documentXml).toContain("QT20261116001");
    expect(documentXml).toContain("壹仟零陆拾元整");
    expect(documentXml).toContain("客户待确认事项");
    expect(documentXml).toContain("客户方确认（甲方）");
    expect(documentXml).toContain("服务提供方（乙方）");
    expect(documentXml).toContain("2026 年 11 月 23 日");
  });

  it("repeats table headers across pages and numbers every item", () => {
    expect(documentXml).toContain("<w:tblHeader/>");
    for (let index = 1; index <= 14; index += 1) expect(documentXml).toContain(`事项${index}`);
    expect(documentXml).toContain("□ 同意　□ 修改　□ 待定");
  });

  it("has A4 page size, margins and page-number fields in the footer", () => {
    expect(documentXml).toContain('w:w="11906"');
    expect(documentXml).toContain('w:h="16838"');
    expect(footerXml).toContain("PAGE");
    expect(footerXml).toContain("NUMPAGES");
  });

  it("contains no internal accounting terms in any part", () => {
    assertNoInternal(allXml);
  });

  it("marks CJK fonts and core properties", () => {
    expect(entries.find(entry => entry.name === "word/styles.xml")?.data.toString("utf8")).toContain("eastAsia");
    expect(coreXml).toContain("客户需求与报价确认单");
  });
});

describe("minipdf writer", () => {
  function page(text: string): PdfPage {
    return { jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]), imageWidth: 2, imageHeight: 1, runs: [{ text, x: 40, y: 800, size: 10 }] };
  }

  it("assembles a parseable PDF skeleton with text layer", () => {
    const pdf = buildPdf([page("客户需求与报价确认单"), page("第二页")], { title: "test" });
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(pdf.subarray(-6).toString("latin1")).toContain("%%EOF");
    const text = extractPdfText(pdf);
    expect(text).toContain("客户需求与报价确认单");
    expect(text).toContain("第二页");
    expect(pdf.toString("latin1")).toContain("/Type /Pages");
    expect(pdf.toString("latin1")).toContain("/DCTDecode");
  });

  it("encodes BMP-plane characters as replacement and keeps ASCII", () => {
    expect(extractPdfText(buildPdf([page("A1 与 emoji 𝕏")], { title: "t" }))).toContain("A1 与 emoji");
  });
});

describe("confirmation pdf content", () => {
  it("renders all items and key fields into the text layer without internal terms", async () => {
    const { buildConfirmationPdf } = await import("./quoteConfirmationPdf");
    const pdf = await buildConfirmationPdf(doc());
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    const text = extractPdfText(pdf);
    expect(text).toContain("客户需求与报价确认单");
    expect(text).toContain("QT20261116001");
    expect(text).toContain("¥1,060.00");
    expect(text).toContain("客户待确认事项");
    expect(text).toContain("事项1");
    expect(text).toContain("事项14");
    expect(text).toContain("客户方确认（甲方）");
    assertNoInternal(text);
    // 14 个长条目 + 摘要 + 签署区必然跨页。
    const pageCount = pdf.toString("latin1").match(/\/Type \/Page[^s]/g)?.length ?? 0;
    expect(pageCount).toBeGreaterThanOrEqual(2);
    // 跨页表头重复：第二页也应出现表头文字。
    expect(text.match(/客户确认结论 \/ 填写栏/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });
});
