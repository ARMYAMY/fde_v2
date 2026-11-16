// @vitest-environment happy-dom
import { act, useEffect, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_TAX_CONFIG, applyCopilotActions, computeBuilderQuote,
  type BuilderItem, type BuilderRole, type BuilderTaxConfig, type CopilotAction,
} from "../contracts/builder";
import { useQuoteBuilder } from "../src/hooks/useQuoteBuilder";

const api = vi.hoisted(() => ({ parse: vi.fn(), apply: vi.fn() }));
vi.mock("../src/providers/trpc", () => ({
  trpc: { useUtils: () => ({ client: { quote: { copilotParse: { mutate: api.parse } } } }) },
}));

import { BuilderCopilot } from "../src/components/quote/BuilderCopilot";

type ParseResult = {
  actions: CopilotAction[];
  reply: string;
  warnings: string[];
  requiresConfirmation?: boolean;
  diff?: unknown[];
};
const ROLES: BuilderRole[] = [{ id: "architect", name: "方案架构师", pricePerDay: 2000, costPerDay: 1000 }];
const INITIAL_ITEMS: BuilderItem[] = [{
  id: "design", kind: "custom", name: "方案设计", note: "交付系统设计方案", roleId: "architect",
  taxCategory: "service_6", days: 5, factor: 1, headcount: 0, months: 0, extraCost: 0,
  discountPct: null, priceOverride: null,
}];
const result = (actions: CopilotAction[], extra: Partial<ParseResult> = {}): ParseResult => ({ actions, reply: "已整理好修改。", warnings: [], ...extra });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

type HarnessProps = {
  roles?: BuilderRole[];
  taxConfig?: BuilderTaxConfig;
  disabled?: boolean;
  externalDays?: number;
  externalDiscount?: number;
  forceClosed?: boolean;
};
function Harness({ roles = ROLES, taxConfig = DEFAULT_TAX_CONFIG, disabled = false, externalDays, externalDiscount, forceClosed = false }: HarnessProps) {
  const builder = useQuoteBuilder(INITIAL_ITEMS, 100);
  const [open, setOpen] = useState(false);
  const { updateItem, setDiscount } = builder;
  useEffect(() => { if (externalDays !== undefined) updateItem("design", { days: externalDays }); }, [externalDays, updateItem]);
  useEffect(() => { if (externalDiscount !== undefined) setDiscount(externalDiscount); }, [externalDiscount, setDiscount]);
  return (
    <>
      <output aria-label="当前含税总价">{computeBuilderQuote(builder.items, roles, builder.discountPct, taxConfig).totals.totalCents}</output>
      <output aria-label="当前交付说明">{builder.items[0]?.note}</output>
      <button type="button" onClick={() => setOpen(true)}>打开改单助手</button>
      <button type="button" disabled={!builder.canUndo} onClick={builder.undo}>撤销</button>
      <BuilderCopilot
        open={open && !forceClosed} onClose={() => setOpen(false)} items={builder.items} roles={roles}
        discountPct={builder.discountPct} taxConfig={taxConfig} disabled={disabled}
        onApply={actions => {
          api.apply(actions);
          const next = applyCopilotActions(builder.items, builder.discountPct, actions);
          builder.applyPlan(next.items, next.discountPct, "AI 助手修改");
        }}
      />
    </>
  );
}

let host: HTMLDivElement;
let root: Root;
let rootMounted: boolean;
let scrollIntoView: ReturnType<typeof vi.fn>;
async function render(node: ReactNode) { await act(async () => root.render(node)); }
function button(name: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll("button")).find(candidate => (candidate.getAttribute("aria-label") || candidate.textContent?.trim()) === name);
  if (!found) throw new Error(`Missing button: ${name}`);
  return found;
}
function dialog(): HTMLElement {
  const found = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!found) throw new Error("Missing Copilot dialog");
  return found;
}
function input(): HTMLInputElement {
  const found = dialog().querySelector<HTMLInputElement>('[aria-label="修改要求"]');
  if (!found) throw new Error("Missing instruction input");
  return found;
}
function total(): number { return Number(host.querySelector('[aria-label="当前含税总价"]')!.textContent); }
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function fill(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function open(props: HarnessProps = {}) {
  await render(<Harness {...props} />);
  button("打开改单助手").focus();
  await click(button("打开改单助手"));
}
async function send(instruction: string) {
  await fill(instruction);
  await click(button("发送修改要求"));
}
async function settle(check: () => void) {
  await vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); check(); }, { timeout: 3000, interval: 10 });
}
async function unmount() {
  await act(async () => root.unmount());
  rootMounted = false;
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView;
  api.parse.mockResolvedValue(result([{ op: "set_discount", value: 90 }]));
  host = document.createElement("div"); document.body.append(host); root = createRoot(host); rootMounted = true;
});
afterEach(async () => {
  if (rootMounted) await unmount();
  host.remove(); document.body.innerHTML = "";
});

describe("AI 改单的高影响确认", () => {
  it("展示实际差异和当前税率的前后总价，一次确认应用，可撤销且保留会话", async () => {
    const taxConfig = { ...DEFAULT_TAX_CONFIG, serviceTaxPct: 9 };
    api.parse.mockResolvedValue(result([{ op: "set_discount", value: 90 }], {
      requiresConfirmation: false,
      diff: [{ field: "total", before: 1, after: 2 }],
      warnings: ["请核对本次整单折扣。"],
    }));
    await open({ taxConfig });
    const currentDialog = dialog();
    expect(document.getElementById(currentDialog.getAttribute("aria-labelledby")!)?.textContent).toContain("AI 改单助手");
    expect(document.getElementById(currentDialog.getAttribute("aria-describedby")!)?.textContent).toContain("撤销");
    expect(document.activeElement).toBe(input());
    await send("打 9 折");
    await settle(() => expect(dialog().querySelector('[aria-label="待确认的报价修改"]')).not.toBeNull());
    expect(api.parse).toHaveBeenCalledWith(expect.objectContaining({ instruction: "打 9 折", taxConfig }), { signal: expect.any(AbortSignal) });
    expect(api.apply).not.toHaveBeenCalled();
    expect(total()).toBe(1_090_000);
    expect(dialog().textContent).toContain("整单应付比例");
    expect(dialog().textContent).toContain("修改前：100%");
    expect(dialog().textContent).toContain("修改后：90%");
    expect(dialog().textContent).toContain("修改前含税总价¥10,900");
    expect(dialog().textContent).toContain("修改后含税总价¥9,810");
    expect(dialog().textContent).toContain("请核对本次整单折扣。");
    expect(dialog().querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    const confirm = button("确认应用");
    await act(async () => { confirm.click(); confirm.click(); });
    expect(api.apply).toHaveBeenCalledTimes(1);
    expect(total()).toBe(981_000);
    expect(dialog().querySelector('[aria-label="待确认的报价修改"]')).toBeNull();
    expect(dialog().textContent).toContain("已应用修改");
    expect(input().value).toBe("");
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "end" });
    await click(button("关闭对话"));
    await settle(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(document.activeElement).toBe(button("打开改单助手"));
    await click(button("撤销"));
    expect(total()).toBe(1_090_000);
    await click(button("打开改单助手"));
    expect(dialog().textContent).toContain("打 9 折");
    expect(dialog().textContent).toContain("已应用修改");
    expect(api.parse).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: "税目", action: { op: "set_item_tax", itemId: "design", taxCategory: "hardware_13" } as CopilotAction, label: "税目", before: "服务（6%）", after: "硬件代采（13%）", price: "¥11,300" },
    { name: "对外价格", action: { op: "set_item_price_override", itemId: "design", value: 8000 } as CopilotAction, label: "对外未税原价（折前）", before: "按价目表计算", after: "¥8,000", price: "¥8,480" },
    { name: "删除交付范围", action: { op: "remove_item", itemId: "design" } as CopilotAction, label: "删除「方案设计」", before: "交付系统设计方案", after: "已删除", price: "¥0" },
  ])("$name 即使缺少服务端确认标志也要确认，取消不改金额", async ({ action, label, before, after, price }) => {
    api.parse.mockResolvedValue(result([action]));
    await open(); await send(`调整${label}`);
    await settle(() => expect(dialog().textContent).toContain("确认本次修改"));
    expect(api.apply).not.toHaveBeenCalled();
    expect(total()).toBe(1_060_000);
    const preview = dialog().querySelector('[aria-label="待确认的报价修改"]')!;
    expect(preview.textContent).toContain(label);
    expect(preview.textContent).toContain(before);
    expect(preview.textContent).toContain(after);
    expect(preview.textContent).toContain(`修改后含税总价${price}`);
    await click(button("取消修改"));
    expect(total()).toBe(1_060_000);
    expect(api.apply).not.toHaveBeenCalled();
    expect(input().value).toBe(`调整${label}`);
    expect(dialog().querySelector('[aria-label="待确认的报价修改"]')).toBeNull();
  });
});

describe("过期的 AI 结果不覆盖当前报价", () => {
  it.each([
    { name: "明细", props: { externalDays: 8 }, amount: 1_696_000 },
    { name: "整单折扣", props: { externalDiscount: 80 }, amount: 848_000 },
    { name: "角色单价", props: { roles: [{ ...ROLES[0], pricePerDay: 3000 }] }, amount: 1_590_000 },
    { name: "税率", props: { taxConfig: { ...DEFAULT_TAX_CONFIG, serviceTaxPct: 8 } }, amount: 1_080_000 },
  ])("请求期间$name变化，迟到结果作废并解释", async ({ props, amount }) => {
    const pending = deferred<ParseResult>();
    api.parse.mockReturnValue(pending.promise);
    await open(); await send("打 9 折");
    await render(<Harness {...props} />);
    expect(total()).toBe(amount);
    await act(async () => pending.resolve(result([{ op: "set_discount", value: 90 }])));
    await settle(() => expect(dialog().textContent).toContain("本次 AI 结果已作废"));
    expect(total()).toBe(amount);
    expect(api.apply).not.toHaveBeenCalled();
    expect(dialog().querySelector('[aria-label="待确认的报价修改"]')).toBeNull();
    expect(input().value).toBe("打 9 折");
    expect(input().disabled).toBe(false);
  });

  it("请求期间改过明细又撤回原值，也不能应用旧结果", async () => {
    const pending = deferred<ParseResult>(); api.parse.mockReturnValue(pending.promise);
    await open(); await send("第一项改成 10 人天");
    await render(<Harness externalDays={8} />);
    await render(<Harness externalDays={5} />);
    expect(total()).toBe(1_060_000);
    await act(async () => pending.resolve(result([{ op: "set_item_days", itemId: "design", days: 10 }])));
    expect(api.apply).not.toHaveBeenCalled();
    expect(total()).toBe(1_060_000);
    expect(dialog().textContent).toContain("本次 AI 结果已作废");
  });

  it("等待确认期间明细变化，移除旧预览并要求重新发送", async () => {
    await open(); await send("打 9 折");
    await settle(() => expect(dialog().textContent).toContain("确认本次修改"));
    await render(<Harness externalDays={8} />);
    expect(dialog().querySelector('[aria-label="待确认的报价修改"]')).toBeNull();
    expect(dialog().textContent).toContain("本次 AI 结果已作废");
    expect(total()).toBe(1_696_000);
    expect(api.apply).not.toHaveBeenCalled();
    expect(input().value).toBe("打 9 折");
  });
});

describe("关闭与取消中断传输", () => {
  it.each(["关闭按钮", "Escape", "取消请求", "外部关闭", "禁用编辑", "卸载"])("%s 会 abort 请求，迟到结果不落入报价或会话", async mode => {
    const pending = deferred<ParseResult>();
    const aborted = vi.fn();
    let signal!: AbortSignal;
    // 故意让传输忽略 abort 后仍返回，以同时验证信号和迟到结果保护。
    api.parse.mockImplementation((_input: unknown, options: { signal: AbortSignal }) => {
      signal = options.signal; signal.addEventListener("abort", aborted); return pending.promise;
    });
    await open(); await send("第一项改成 10 人天");
    expect(signal.aborted).toBe(false);
    if (mode === "关闭按钮") await click(button("关闭对话"));
    if (mode === "Escape") await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    if (mode === "取消请求") await click(button("取消请求"));
    if (mode === "外部关闭") await render(<Harness forceClosed />);
    if (mode === "禁用编辑") await render(<Harness disabled />);
    if (mode === "卸载") await unmount();
    expect(signal.aborted).toBe(true);
    expect(aborted).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(result([{ op: "set_item_days", itemId: "design", days: 10 }], { reply: "迟到的回复不应出现" })));
    expect(api.apply).not.toHaveBeenCalled();
    if (mode === "卸载") {
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    } else {
      expect(total()).toBe(1_060_000);
      if (mode === "外部关闭" || mode === "禁用编辑") await render(<Harness />);
      if (!document.querySelector('[role="dialog"]')) await click(button("打开改单助手"));
      expect(dialog().textContent).not.toContain("迟到的回复不应出现");
      expect(dialog().textContent).not.toContain("已应用修改");
      expect(dialog().querySelector('[aria-label="待确认的报价修改"]')).toBeNull();
      expect(input().value).toBe("第一项改成 10 人天");
      expect(input().disabled).toBe(false);
    }
  });
});

describe("AI 失败保留原报价", () => {
  it("失败不改金额并保留输入，直接重试普通人天和说明修改，可一步撤销", async () => {
    api.parse.mockRejectedValueOnce(new Error("Failed to execute 'json' on 'Response': Unexpected end of JSON input"));
    api.parse.mockResolvedValue(result([
      { op: "set_item_days", itemId: "design", days: 10 },
      { op: "set_item_note", itemId: "design", value: "包含接口设计与部署方案" },
    ], { requiresConfirmation: true }));
    await open(); await send("第一项改成 10 人天，说明包含接口设计与部署方案");
    await settle(() => expect(dialog().textContent).toContain("输入已保留，可以直接重试"));
    expect(total()).toBe(1_060_000);
    expect(api.apply).not.toHaveBeenCalled();
    expect(input().value).toBe("第一项改成 10 人天，说明包含接口设计与部署方案");
    expect(input().disabled).toBe(false);
    expect(dialog().textContent).not.toContain("Unexpected end");
    await click(button("发送修改要求"));
    await settle(() => expect(api.apply).toHaveBeenCalledTimes(1));
    expect(total()).toBe(2_120_000);
    expect(host.querySelector('[aria-label="当前交付说明"]')?.textContent).toBe("包含接口设计与部署方案");
    expect(dialog().querySelector('[aria-label="待确认的报价修改"]')).toBeNull();
    expect(api.parse).toHaveBeenCalledTimes(2);
    expect(api.parse.mock.calls[1][0]).toEqual(api.parse.mock.calls[0][0]);
    await click(button("关闭对话"));
    await click(button("撤销"));
    expect(total()).toBe(1_060_000);
    expect(host.querySelector('[aria-label="当前交付说明"]')?.textContent).toBe("交付系统设计方案");
  });
});
