// @vitest-environment node
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { builderItemsToProjectConfig, DEFAULT_TAX_CONFIG, type BuilderItem } from "../contracts/builder";
import { computeQuote, defaultPriceBookRules } from "../contracts/quote";
import { buildQuoteWorkbook, quoteWorkbookToArrayBuffer } from "../src/components/quote/quoteExportFiles";

/**
 * 报价单 Excel 导出：锁住客户单据的关键口径——
 * 品牌抬头（logo 失败有文字兜底）、必要信息齐全、金额取服务端快照、
 * 合计公式只引用小计/折扣/税额、A4 打印标题与合并区。
 */

const rules = defaultPriceBookRules();
rules.laborRoles = [{ key: "solution_architect", name: "解决方案架构师", dailyRate: 2400, costDailyRate: 900 }];

const item = (id: string, name: string, note: string, days: number): BuilderItem => ({
  id, kind: "custom", name, note, roleId: "solution_architect", taxCategory: "service_6",
  days, factor: 1, headcount: 0, months: 0, extraCost: 0, discountPct: null,
});

const items: BuilderItem[] = [
  item("a", "整体架构与方案设计", "输出总体架构、部署拓扑与集成方案", 30),
  item("b", "行政执法辅助功能开发", "含事项梳理、流程配置与联调", 40),
  item("c", "上线护航与运维交接", "", 10),
];
const breakdown = computeQuote(builderItemsToProjectConfig(items, 100, DEFAULT_TAX_CONFIG), rules, 1);
const quote = {
  quoteNo: "SZKT-20261117-0002",
  title: "行政执法智能化场景私有化部署（6周交付）",
  customerName: "联想中国",
  ownerName: "本地开发",
  createdAt: "2026-11-17T00:00:00.000Z",
  revisionNo: 2,
};
const presentation = {
  validUntil: "2026-12-31",
  contactName: "王工",
  contactPhone: "13800000000",
  contactEmail: "wang@example.com",
  ownerPhone: "010-88888888",
  ownerEmail: "fde@example.com",
  deliveryScope: "私有化部署、模型推理调优与 12 个月运维交接",
  paymentTerms: "合同签订后 30 日内支付 60%，验收后支付 40%",
  notes: "客户要求 6 周内完成首版上线",
  showLineExplanations: false,
};

function findRow(spec: ReturnType<typeof buildQuoteWorkbook>, label: string): number {
  const index = spec.rows.findIndex(row => row.cells.some(cell => cell?.v === label));
  expect(index).toBeGreaterThanOrEqual(0);
  return index + 1;
}

describe("报价单 Excel 版式与口径", () => {
  // “按模块打包”是 PresentationMode 的 value_pack 分支（旧字面量 "module" 已不存在，运行时行为与之前一致）。
  const spec = buildQuoteWorkbook(quote, breakdown, presentation, "value_pack", {
    fullName: "北京神州鲲泰信息技术有限公司 · FDE 技术交付中心",
    website: "fde.shenzhoukuntai.com",
    defaultOwnerPhone: "",
    defaultOwnerEmail: "",
  });

  it("含必要信息与双品牌抬头锚点", () => {
    const texts = spec.rows.flatMap(row => row.cells.map(cell => cell?.v)).filter(value => typeof value === "string");
    expect(texts).toContain("报价单");
    expect(texts).toContain("报价单号 / NO.");
    expect(texts).toContain("报价版本 / REV.");
    expect(texts).toContain("出具日期 / DATE");
    expect(texts).toContain("报价有效期至 / VALID");
    expect(texts).toContain("联系人 / CONTACT");
    expect(texts).toContain("负责人 / OWNER");
    expect(texts).toContain("价税合计 / TOTAL");
    expect(texts).toContain("人民币大写");
    expect(texts).toContain("商务条款 / TERMS");
    expect(texts.some(value => value?.startsWith("本报价单价格以人民币计"))).toBe(true);
    expect(spec.rows[0].cells[0].v).toBe("神州数码 | 神州鲲泰");
    // 抬头 logo 区与标题区
    expect(spec.merges).toContain("A1:B1");
    expect(spec.merges).toContain("D1:E1");
    // 打印：A4 一页宽、页眉行重复
    expect(spec.printTitleRows).toMatch(/^\$1:\$\d+$/);
    expect(spec.freezeRows).toBeGreaterThan(0);
  });

  it("不含签署区：签署在确认单/合同完成", () => {
    const texts = spec.rows.flatMap(row => row.cells.map(cell => cell?.v)).filter(value => typeof value === "string");
    expect(texts).not.toContain("报价方（单位盖章）：");
    expect(texts).not.toContain("客户确认（签字/盖章）：");
    expect(texts.some(value => value?.startsWith("日期："))).toBe(false);
    // 页脚仍在，且是最后一行
    const lastRow = spec.rows[spec.rows.length - 1];
    expect(String(lastRow.cells[0]?.v)).toContain("报价单号");
  });

  it("金额取服务端快照，合计公式只引用小计/折扣/税额", () => {
    const subtotalRow = findRow(spec, "未税小计");
    const discountRow = findRow(spec, "折扣合计");
    const taxRow = findRow(spec, "增值税");
    const totalRow = findRow(spec, "价税合计 / TOTAL");
    const totalCell = spec.rows[totalRow - 1].cells[4];
    expect(totalCell.v).toBeCloseTo(breakdown.totals.totalCents / 100, 2);
    expect(totalCell.f).toBe(`ROUND(E${subtotalRow}+E${discountRow}+E${taxRow},2)`);
    // 明细金额来自 amountCents，不做前端重算
    const firstDataRow = spec.rows.findIndex(row => row.cells[0]?.v === "01") + 1;
    const amount = spec.rows[firstDataRow - 1].cells[4].v;
    expect(typeof amount).toBe("number");
    expect(amount).toBeCloseTo(breakdown.lines[0].amountCents / 100, 2);
    expect(spec.merges).toContain(`A${totalRow}:C${totalRow}`);
  });

  it("明细表头对齐 A4 五列，不含内部成本分类与长段落", () => {
    const headerRow = spec.rows.findIndex(row => row.cells.some(cell => cell?.v === "金额（元）")) + 1;
    const headers = spec.rows[headerRow - 1].cells.map(cell => cell?.v);
    expect(headers).toEqual(["No.", "项目 / 交付内容", "工作量", "单价（元）", "金额（元）"]);
    const dataRow = spec.rows[headerRow]!.cells.map(cell => cell?.v);
    expect(dataRow[1]).toBe("整体架构与方案设计");
    expect(dataRow[2]).toBe("1 套交付模块");
  });

  it("序列化产物可被 SheetJS 读回：工作表/合并/列宽/公式", async () => {
    const buffer = await quoteWorkbookToArrayBuffer(spec);
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync("tmp/quote-workbook", { recursive: true });
    writeFileSync("tmp/quote-workbook/sample.xlsx", Buffer.from(buffer));
    const book = XLSX.read(new Uint8Array(buffer), { type: "array", cellStyles: true });
    expect(book.SheetNames).toEqual(["报价单"]);
    const sheet = book.Sheets["报价单"];
    expect(sheet["!cols"]).toHaveLength(5);
    expect((sheet["!merges"] ?? []).length).toBe((spec.merges ?? []).length);
    const totalRow = findRow(spec, "价税合计 / TOTAL");
    expect(String(sheet[`E${totalRow}`].f)).toContain("ROUND");
    expect(sheet[`A${findRow(spec, "项目名称 / SUBJECT")}`].v).toBe("项目名称 / SUBJECT");
    // 品牌图在 Node 测试环境不可用：保留文字品牌兜底
    expect(sheet["A1"].v).toBe("神州数码 | 神州鲲泰");
    expect(book.Props?.Title).toContain("SZKT-20261117-0002");
  });
});
