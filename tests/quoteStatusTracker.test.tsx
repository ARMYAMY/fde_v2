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
  // events 显式标为可变数组：`as const` 会把空数组收紧成 readonly []，与组件 Props 的 StatusEvent[] 不兼容。
  const base = {
    quoteId: 1, canEdit: true, canApprove: false, approvalGate: normalGate, isPending: false,
    events: [] as Parameters<typeof QuoteStatusTracker>[0]["events"], updatedAt: new Date(), onChange,
  } as const;
  await act(async () => { root.render(<QuoteStatusTracker {...base} {...props} />); });
}
function text() { return document.body.textContent ?? ""; }
function button(label: string): HTMLButtonElement {
  // 选择器同时覆盖真实 <button> 与下拉菜单项（role=menuitem）；断言 .disabled 的调用点都是真实 button。
  const found = Array.from(document.querySelectorAll<HTMLButtonElement>("button, [role=menuitem]")).find(candidate => candidate.textContent?.trim() === label);
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}
async function click(element: Element) { await act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); }
async function fill(element: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function openOtherStates() {
  await act(async () => {
    button("其他状态").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

async function confirmAction(label: string, note?: string) {
  await click(button(label));
  if (note) await fill(document.querySelector("textarea")!, note);
  await click(button("确认更新"));
}

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

it("shows actionable check counts and requires acknowledgement before recording a send", async () => {
  const onViewChecks = vi.fn();
  await render({
    status: "draft",
    onViewChecks,
    ruleFindings: [
      { severity: "warning", area: "completeness", message: "付款条件未填写" },
      { severity: "info", area: "completeness", message: "有效期未填写" },
    ],
  });
  await click(button("1 项待补"));
  expect(onViewChecks).toHaveBeenCalledOnce();
  await click(button("标记已发送"));
  expect(text()).toContain("付款条件未填写");
  expect(text()).not.toContain("有效期未填写");
  expect(button("确认更新").disabled).toBe(true);
  await act(async () => { document.querySelector<HTMLInputElement>("input[type=checkbox]")!.click(); });
  expect(button("确认更新").disabled).toBe(false);
  await click(button("确认更新"));
  expect(onChange).toHaveBeenCalledWith({ status: "sent", note: undefined });
});

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; });

describe("报价进展跟进卡", () => {
  it.each(["rejected", "expired"] as const)("%s 分支步骤条在已发送后结束", async status => {
    await render({ status, events: [{ id: 1, createdAt: daysAgo(0), from: "sent" }] });
    await click(button("查看记录"));
    const steps = document.querySelector('[aria-label="报价状态步骤"]')!;
    expect(steps.textContent).toContain("已发送");
    expect(steps.textContent).not.toContain("已成交");
    expect(steps.textContent).not.toContain("已归档");
  });

  it("待审批直接拒绝的步骤条按实际前一状态分支", async () => {
    await render({ status: "rejected", approvalGate: riskGate, events: [{ id: 1, createdAt: daysAgo(0), from: "pending_approval" }] });
    await click(button("查看记录"));
    const steps = document.querySelector('[aria-label="报价状态步骤"]')!;
    expect(steps.textContent).toContain("待审批");
    expect(steps.textContent).toContain("已拒绝");
    expect(steps.textContent).not.toContain("已发送");
  });

  it.each([
    ["sent", "accepted", "标记已成交"],
    ["accepted", "archived", "归档报价"],
    ["rejected", "draft", "退回草稿"],
    ["expired", "draft", "退回草稿"],
  ] as const)("%s 状态保持进展和下一步入口可见", async (status, target, label) => {
    await render({ status, currentRevisionNo: 3 });
    expect(host.querySelector('[data-testid="quote-status-tracker"]')?.getAttribute("data-status")).toBe(status);
    expect(button("查看记录")).toBeTruthy();
    await confirmAction(label);
    expect(onChange).toHaveBeenCalledWith({ status: target, note: undefined });
  });

  it.each([["标记已拒绝", "rejected"], ["标记已过期", "expired"]])("已发送可通过其他状态选择%s", async (label, status) => {
    await render({ status: "sent" });
    await openOtherStates();
    await confirmAction(label);
    expect(onChange).toHaveBeenCalledWith({ status, note: undefined });
  });

  it("确认失败保留备注，版本变更后禁止提交旧确认", async () => {
    await render({ status: "draft", currentRevisionNo: 0 });
    await click(button("标记已发送"));
    await fill(document.querySelector("textarea")!, "邮件");
    await render({ status: "draft", currentRevisionNo: 0, error: "请求失败" });
    expect(document.querySelector("textarea")?.value).toBe("邮件");
    expect(text()).toContain("请求失败");
    await render({ status: "draft", currentRevisionNo: 1 });
    expect(button("确认更新").disabled).toBe(true);
  });

  it("已归档仍展示进展，终态没有流转动作", async () => {
    await render({ status: "archived" });
    expect(text()).toContain("报价进展已归档");
    expect(host.querySelectorAll("[data-status-target]")).toHaveLength(0);
    expect(host.querySelector("input")).toBeNull();
  });

  it("需要审批的报价退回草稿后按服务端路径重新提交审批", async () => {
    await render({ status: "draft", approvalGate: { ...riskGate, approved: true, approvedBy: 9, canExport: true } });
    expect(host.querySelector('[data-status-target="sent"]')).toBeNull();
    await confirmAction("提交审批");
    expect(onChange).toHaveBeenCalledWith({ status: "pending_approval", note: undefined });
  });

  it("时间线同时展示状态变化和业务备注", async () => {
    await render({ status: "sent", events: [{ id: 1, createdAt: daysAgo(0), actorName: "负责人", summary: "状态：草稿 → 已发送", note: "报价已交客户采购" }] });
    await click(button("查看记录"));
    expect(text()).toContain("状态：草稿 → 已发送");
    expect(text()).toContain("报价已交客户采购");
    expect(text()).toContain("负责人");
  });

  it("普通草稿直接发送，只有一个主行动，其他状态展开后才出现", async () => {
    await render({ status: "draft" });
    expect(text()).toContain("报价进展草稿");
    expect(text()).toContain("标记已发送");
    expect(text()).not.toContain("待审批");
    expect(text()).not.toContain("提交审批");
    expect(host.querySelectorAll("button")).toHaveLength(3);
    expect(Array.from(host.querySelectorAll("button")).some(node => node.textContent?.trim() === "归档报价")).toBe(false);
    await openOtherStates();
    expect(button("其他状态").getAttribute("aria-expanded")).toBe("true");
    await confirmAction("归档报价");
    expect(onChange).toHaveBeenCalledWith({ status: "archived", note: undefined });
  });

  it("填备注后点击普通主行动，带备注一起提交", async () => {
    await render({ status: "draft" });
    expect(document.querySelector("textarea")).toBeNull();
    await click(button("标记已发送"));
    expect(onChange).not.toHaveBeenCalled();
    expect(text()).toContain("请确认报价已发给客户");
    await fill(document.querySelector("textarea")!, " 客户周三确认预算 ");
    await click(button("确认更新"));
    expect(onChange).toHaveBeenCalledWith({ status: "sent", note: "客户周三确认预算" });
  });

  it("超折扣和低毛利草稿的主行动为提交审批，并解释两个原因", async () => {
    await render({ status: "draft", approvalGate: riskGate });
    expect(text()).toContain("折扣超过审批阈值");
    expect(text()).toContain("预计毛利低于红线");
    expect(text()).toContain("批准前不能对外导出");
    expect(Array.from(host.querySelectorAll("button")).some(node => node.textContent?.includes("标记已发送"))).toBe(false);
    await confirmAction("提交审批");
    expect(onChange).toHaveBeenCalledWith({ status: "pending_approval", note: undefined });
  });

  it("待批负责人只能等待管理员或展开其他状态，不能批准发送", async () => {
    await render({ status: "pending_approval", approvalGate: riskGate });
    expect(text()).toContain("报价进展待审批");
    expect(text()).toContain("待有权限的审批人领取");
    expect(Array.from(host.querySelectorAll("button")).some(node => /批准|已发送/.test(node.textContent ?? ""))).toBe(false);
    await openOtherStates();
    await confirmAction("撤回审批");
    expect(onChange).toHaveBeenCalledWith({ status: "draft", note: undefined });
    expect(onChange).not.toHaveBeenCalledWith(expect.objectContaining({ status: "sent" }));
  });

  it("管理员批准待批修订时保留审批说明", async () => {
    await render({ status: "pending_approval", approvalGate: riskGate, canApprove: true });
    await confirmAction("批准报价", "已核对交付范围，同意本次折扣");
    expect(onChange).toHaveBeenCalledWith({ status: "approved", note: "已核对交付范围，同意本次折扣" });
  });

  it("指定审批人无编辑权也能批准，但看不到其他状态入口", async () => {
    await render({ status: "pending_approval", approvalGate: riskGate, canApprove: true, canEdit: false });
    expect(text()).toContain("请核对当前修订");
    expect(Array.from(host.querySelectorAll("button")).some(node => node.textContent?.includes("批准报价"))).toBe(true);
    expect(Array.from(host.querySelectorAll("button")).some(node => node.textContent?.includes("其他状态"))).toBe(false);
    await confirmAction("批准报价");
    expect(onChange).toHaveBeenCalledWith({ status: "approved", note: undefined });
  });

  it.each([false, true])("未知成本待批不可批准、拒绝或归档，可审批=%s", async canApprove => {
    await render({ status: "pending_approval", approvalGate: unknownGate, canApprove });
    expect(text()).toContain("成本待补全");
    expect(text()).toContain("管理员也不能批准、导出或生成合同");
    expect(text()).toContain("新价目表补全成本");
    if (!canApprove) await openOtherStates();
    const actions = Array.from(host.querySelectorAll("button")).map(node => node.textContent ?? "");
    expect(actions.some(label => /批准|已拒绝|已归档|已发送/.test(label))).toBe(false);
    if (canApprove) {
      await confirmAction("退回修改", "补齐成本");
      expect(onChange).toHaveBeenCalledWith({ status: "draft", note: "补齐成本", returnApproval: true });
    } else {
      await confirmAction("撤回审批");
      expect(onChange).toHaveBeenCalledWith({ status: "draft", note: undefined });
    }
  });

  it("未知成本草稿可提交待审批但不能直接发送或归档", async () => {
    await render({ status: "draft", approvalGate: unknownGate, canApprove: true });
    expect(Array.from(host.querySelectorAll("button")).some(node => node.textContent?.includes("其他状态"))).toBe(false);
    await confirmAction("提交审批");
    expect(onChange).toHaveBeenCalledWith({ status: "pending_approval", note: undefined });
  });

  it("同一报价的新修订重新显示审批步骤，不继承旧修订批准", async () => {
    await render({ status: "sent", approvalGate: { ...riskGate, approved: true, approvedBy: 9, canExport: true } });
    expect(text()).toContain("当前修订已获批准");
    await render({ status: "draft", approvalGate: riskGate });
    expect(text()).not.toContain("当前修订已获批准");
    await confirmAction("提交审批");
    expect(onChange).toHaveBeenCalledWith({ status: "pending_approval", note: undefined });
  });

  it("没有审批数据时不提供发送操作", async () => {
    await render({ status: "draft", approvalGate: null });
    expect(text()).toContain("审批信息暂不可用");
    expect(Array.from(host.querySelectorAll("button")).some(node => node.textContent?.includes("已发送"))).toBe(false);
  });

  it("状态保存期间不能改备注、清空或重复提交", async () => {
    await render({ status: "pending_approval", approvalGate: riskGate, canApprove: true });
    await click(button("批准报价"));
    await fill(document.querySelector("textarea")!, "审批核对完成");
    await render({ status: "pending_approval", approvalGate: riskGate, canApprove: true, isPending: true });
    expect(document.querySelector("textarea")!.disabled).toBe(true);
    expect(button("确认更新").disabled).toBe(true);
    expect(button("取消").disabled).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("已发送超过一周提示跟进，6 天时不提示", async () => {
    await render({ status: "sent", lastEventAt: daysAgo(6), updatedAt: daysAgo(6) });
    expect(text()).not.toContain("没动静");
    await render({ status: "sent", lastEventAt: daysAgo(7), updatedAt: daysAgo(7) });
    expect(text()).toContain("已发送 7 天没动静");
  });

  it("反馈和时间线可追溯，其他状态默认折叠", async () => {
    await render({ status: "sent", events: [{ id: 1, createdAt: daysAgo(3), note: "客户压价 5%" }] });
    expect(text()).not.toContain("客户压价 5%");
    await click(button("查看记录"));
    expect(document.querySelector('[aria-label="流转时间线"]')).not.toBeNull();
    expect(text()).toContain("客户压价 5%");
    expect(button("其他状态").getAttribute("aria-expanded")).toBe("false");
    expect(text()).not.toContain("为什么没成");
  });

  it.each(["accepted", "archived"] as const)("%s 后不再催促，时间线仍可追溯", async status => {
    await render({ status, lastEventAt: daysAgo(30), events: [{ id: 1, createdAt: daysAgo(30), note: "按 95% 成交" }] });
    expect(text()).not.toMatch(/没动静|提醒/);
    await click(button("查看记录"));
    expect(text()).toContain("按 95% 成交");
  });

  it("不可编辑且不可审批时只读展示，不出现操作按钮", async () => {
    await render({ status: "pending_approval", approvalGate: riskGate, canEdit: false, canApprove: false });
    expect(text()).toContain("报价进展待审批");
    expect(host.querySelector("input")).toBeNull();
    expect(host.querySelectorAll("button")).toHaveLength(1);
    expect(button("查看记录")).toBeTruthy();
  });
});
