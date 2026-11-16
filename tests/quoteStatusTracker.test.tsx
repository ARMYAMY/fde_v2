// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QuoteStatus } from "../contracts/quote";
import { QuoteStatusTracker, type QuoteApprovalGate } from "../src/components/quote/QuoteStatusTracker";

const onChange = vi.fn();
const normalGate: QuoteApprovalGate = { requiresApproval: false, costUnknown: false, belowMarginFloor: false, reasons: [], approved: false, approvedBy: null, canExport: true };
const riskGate: QuoteApprovalGate = { ...normalGate, requiresApproval: true, reasons: ["discount", "low_margin"], belowMarginFloor: true, canExport: false };
const unknownGate: QuoteApprovalGate = { ...riskGate, reasons: ["cost_unknown"], costUnknown: true, belowMarginFloor: false };

let host: HTMLDivElement;
let root: Root;
async function render(props: Partial<Parameters<typeof QuoteStatusTracker>[0]> & { status: QuoteStatus }) {
  const base = {
    quoteId: 1, canEdit: true, isAdmin: false, approvalGate: normalGate, isPending: false, events: [], updatedAt: new Date(), onChange,
  } as const;
  await act(async () => { root.render(<QuoteStatusTracker {...base} {...props} />); });
}
function text() { return host.textContent ?? ""; }
function button(label: string): HTMLButtonElement {
  const found = Array.from(host.querySelectorAll("button")).find(candidate => candidate.textContent?.includes(label));
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}
async function click(element: Element) { await act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); }
async function fill(element: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; });

describe("报价进展跟进卡", () => {
  it("普通草稿直接发送，只有一个主行动，其他结果展开后才出现", async () => {
    await render({ status: "draft" });
    expect(text()).toContain("当前：草稿");
    expect(text()).toContain("下一步：已发客户");
    expect(text()).not.toContain("待审批");
    expect(text()).not.toContain("提交审批");
    expect(host.querySelectorAll("button")).toHaveLength(3);
    expect(Array.from(host.querySelectorAll("button")).some(node => node.textContent?.trim() === "已归档")).toBe(false);
    await click(button("其他结果"));
    expect(button("其他结果").getAttribute("aria-expanded")).toBe("true");
    await click(button("已归档"));
    expect(onChange).toHaveBeenCalledWith({ status: "archived", note: undefined });
  });

  it("填备注后点击普通主行动，带备注一起提交", async () => {
    await render({ status: "draft" });
    await fill(host.querySelector("input")!, " 客户周三确认预算 ");
    await click(button("下一步：已发客户"));
    expect(onChange).toHaveBeenCalledWith({ status: "sent", note: "客户周三确认预算" });
  });

  it("超折扣和低毛利草稿的主行动为提交审批，并解释两个原因", async () => {
    await render({ status: "draft", approvalGate: riskGate });
    expect(text()).toContain("折扣超过审批阈值");
    expect(text()).toContain("预计毛利低于红线");
    expect(text()).toContain("批准前不能对外导出");
    expect(Array.from(host.querySelectorAll("button")).some(node => node.textContent?.includes("下一步：已发客户"))).toBe(false);
    await click(button("提交审批"));
    expect(onChange).toHaveBeenCalledWith({ status: "pending_approval", note: undefined });
  });

  it("待批负责人只能等待管理员或展开其他结果，不能批准发送", async () => {
    await render({ status: "pending_approval", approvalGate: riskGate });
    expect(text()).toContain("当前：待审批");
    expect(text()).toContain("等待管理员审批");
    expect(Array.from(host.querySelectorAll("button")).some(node => /批准|已发客户/.test(node.textContent ?? ""))).toBe(false);
    await click(button("其他结果"));
    await click(button("草稿"));
    expect(onChange).toHaveBeenCalledWith({ status: "draft", note: undefined });
    expect(onChange).not.toHaveBeenCalledWith(expect.objectContaining({ status: "sent" }));
  });

  it("管理员批准待批修订时保留审批说明", async () => {
    await render({ status: "pending_approval", approvalGate: riskGate, isAdmin: true });
    expect(text()).toContain("批准只对当前修订有效");
    await fill(host.querySelector('input[aria-label="审批说明（可选）"]')!, "已核对交付范围，同意本次折扣");
    await click(button("管理员批准并发送"));
    expect(onChange).toHaveBeenCalledWith({ status: "sent", note: "已核对交付范围，同意本次折扣" });
  });

  it.each([false, true])("未知成本待批不可批准、拒绝或归档，管理员=%s", async isAdmin => {
    await render({ status: "pending_approval", approvalGate: unknownGate, isAdmin });
    expect(text()).toContain("成本待补全");
    expect(text()).toContain("管理员也不能批准或导出");
    expect(text()).toContain("新价目表补全成本");
    await click(button("其他结果"));
    const actions = Array.from(host.querySelectorAll("button")).map(node => node.textContent ?? "");
    expect(actions.some(label => /批准|未成交|已归档|已发客户/.test(label))).toBe(false);
    await click(button("草稿"));
    expect(onChange).toHaveBeenCalledWith({ status: "draft", note: undefined });
  });

  it("未知成本草稿可提交待审批但不能直接发送或归档", async () => {
    await render({ status: "draft", approvalGate: unknownGate, isAdmin: true });
    expect(Array.from(host.querySelectorAll("button")).some(node => node.textContent?.includes("其他结果"))).toBe(false);
    await click(button("提交审批"));
    expect(onChange).toHaveBeenCalledWith({ status: "pending_approval", note: undefined });
  });

  it("同一报价的新修订重新显示审批步骤，不继承旧修订批准", async () => {
    await render({ status: "sent", approvalGate: { ...riskGate, approved: true, approvedBy: 9, canExport: true } });
    expect(text()).toContain("当前修订已获批准");
    await render({ status: "draft", approvalGate: riskGate });
    expect(text()).not.toContain("当前修订已获批准");
    await click(button("提交审批"));
    expect(onChange).toHaveBeenCalledWith({ status: "pending_approval", note: undefined });
  });

  it("没有审批数据时不提供发送操作", async () => {
    await render({ status: "draft", approvalGate: null });
    expect(text()).toContain("审批信息暂不可用");
    expect(Array.from(host.querySelectorAll("button")).some(node => node.textContent?.includes("已发客户"))).toBe(false);
  });

  it("状态保存期间不能改备注、清空或重复提交", async () => {
    await render({ status: "pending_approval", approvalGate: riskGate, isAdmin: true });
    await fill(host.querySelector("input")!, "审批核对完成");
    await render({ status: "pending_approval", approvalGate: riskGate, isAdmin: true, isPending: true });
    expect(host.querySelector("input")!.disabled).toBe(true);
    expect(button("清空备注").disabled).toBe(true);
    await click(button("管理员批准并发送"));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("已发送超过一周提示跟进，6 天时不提示", async () => {
    await render({ status: "sent", lastEventAt: daysAgo(6), updatedAt: daysAgo(6) });
    expect(text()).not.toContain("没动静");
    await render({ status: "sent", lastEventAt: daysAgo(7), updatedAt: daysAgo(7) });
    expect(text()).toContain("已发客户 7 天没动静");
    expect(text()).toContain("不用现在处理也行");
  });

  it("反馈和时间线可追溯，其他结果默认折叠", async () => {
    await render({ status: "sent", events: [{ id: 1, createdAt: daysAgo(3), note: "客户压价 5%" }] });
    expect(text()).toContain("进展时间线 · 1 条");
    expect(text()).toContain("客户压价 5%");
    expect(button("其他结果").getAttribute("aria-expanded")).toBe("false");
    expect(text()).not.toContain("为什么没成");
  });

  it.each(["accepted", "archived"] as const)("%s 后不再催促，时间线仍可追溯", async status => {
    await render({ status, lastEventAt: daysAgo(30), events: [{ id: 1, createdAt: daysAgo(30), note: "按 95% 成交" }] });
    expect(text()).not.toMatch(/没动静|提醒/);
    expect(text()).toContain("按 95% 成交");
  });

  it("不可编辑时只读展示，不出现操作按钮", async () => {
    await render({ status: "pending_approval", approvalGate: riskGate, canEdit: false, isAdmin: true });
    expect(text()).toContain("当前：待审批");
    expect(host.querySelector("input")).toBeNull();
    expect(host.querySelectorAll("button")).toHaveLength(0);
  });
});
