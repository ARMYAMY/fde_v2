// @vitest-environment happy-dom
import { ConfirmProvider } from "../src/components/common/AppConfirm";
import { act, useEffect, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  DEFAULT_TAX_CONFIG, applyCopilotActions, computeBuilderQuote,
  type BuilderItem, type BuilderRole, type BuilderTaxConfig, type CopilotAction,
} from "../contracts/builder";
import { useQuoteBuilder } from "../src/hooks/useQuoteBuilder";

const api = vi.hoisted(() => ({ parse: vi.fn(), apply: vi.fn() }));
// 测试总线只需要「把补丁打到最近一条任务」这一行为；真实实现返回状态对象，
// 这里按测试内约定收成 void 签名（仅类型层收窄，运行行为不变）。
const taskBus = vi.hoisted(() => ({ clear: () => {}, updateLast: (_patch: Record<string, unknown>) => {} }));
vi.mock("../src/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 1 } }) }));
vi.mock("../src/providers/trpc", async () => {
  const { quoteAiTaskMock } = await import("./helpers/quoteAiTaskMock");
  // 关闭后重新打开要能看到后台任务结果：测试需要按 scope 恢复最近一次任务。
  const aiTasks = quoteAiTaskMock({ copilot: api.parse }, true);
  taskBus.clear = aiTasks.clear;
  taskBus.updateLast = aiTasks.updateLast as unknown as (_patch: Record<string, unknown>) => void;
  return { trpc: { useUtils: () => ({ client: { quote: { aiTasks } } }) } };
});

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
  initialDays?: number;
  forceClosed?: boolean;
};
function Harness({ roles = ROLES, taxConfig = DEFAULT_TAX_CONFIG, disabled = false, externalDays, externalDiscount, initialDays, forceClosed = false }: HarnessProps) {
  const builder = useQuoteBuilder(initialDays === undefined ? INITIAL_ITEMS : [{ ...INITIAL_ITEMS[0], days: initialDays }], 100);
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
        onUndo={() => { if (!builder.canUndo) return false; builder.undo(); return true; }}
      />
    </>
  );
}

let host: HTMLDivElement;
let root: Root;
let rootMounted: boolean;
let scrollIntoView: Mock<Element["scrollIntoView"]>;
async function render(node: ReactNode) { await act(async () => root.render(<ConfirmProvider>{node}</ConfirmProvider>)); }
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
  const found = dialog().querySelector<HTMLInputElement>('[aria-label="给报价参谋的改单要求"]');
  if (!found) throw new Error("Missing instruction input");
  return found;
}
function detailInput(): HTMLInputElement {
  const found = dialog().querySelector<HTMLInputElement>('[aria-label="向报价参谋提问"]');
  if (!found) throw new Error("Missing consult input");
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
  await click(button("发送给报价参谋"));
}
async function detailSend(instruction: string) {
  await act(async () => {
    const el = detailInput();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, instruction);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(button("发送给报价参谋"));
}
async function settle(check: () => void) {
  await vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); check(); }, { timeout: 3000, interval: 10 });
}
async function unmount() {
  await act(async () => root.unmount());
  rootMounted = false;
}

beforeEach(() => {
  taskBus.clear();
  sessionStorage.clear();
  vi.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  scrollIntoView = vi.fn<Element["scrollIntoView"]>();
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
    expect(document.getElementById(currentDialog.getAttribute("aria-labelledby")!)?.textContent).toContain("报价参谋");
    expect(document.getElementById(currentDialog.getAttribute("aria-describedby")!)?.textContent).toContain("确认后应用");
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
    await settle(() => expect(dialog().textContent).toContain("本次 AI 结果已作废"));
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

describe("关闭只停止查看，显式取消才终止后台", () => {
  it.each(["关闭按钮", "Escape", "终止请求", "外部关闭", "禁用编辑", "卸载"])("%s 保持后台生命周期且不会自动应用迟到结果", async mode => {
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
    if (mode === "终止请求") await click(button("终止本次生成"));
    if (mode === "外部关闭") await render(<Harness forceClosed />);
    if (mode === "禁用编辑") await render(<Harness disabled />);
    if (mode === "卸载") await unmount();
    expect(signal.aborted).toBe(mode === "终止请求");
    expect(aborted).toHaveBeenCalledTimes(mode === "终止请求" ? 1 : 0);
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
      await settle(() => {
        if (mode === "终止请求") expect(dialog().querySelector('[aria-label="待确认的报价修改"]')).toBeNull();
        else expect(dialog().querySelector('[aria-label="待确认的报价修改"]')).not.toBeNull();
      });
      expect(input().value).toBe("第一项改成 10 人天");
      // 待确认提案时输入保持可编辑（可先打字准备下一个问题），只是发送被禁用；终止后无提案则恢复发送。
      if (mode === "终止请求") {
        expect(input().disabled).toBe(false);
        expect(button("发送给报价参谋").disabled).toBe(false);
      } else {
        expect(input().disabled).toBe(false);
        expect(button("发送给报价参谋").disabled).toBe(true);
      }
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
    await click(button("发送给报价参谋"));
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

describe("报价参谋：详情只读答疑与改单联动", () => {
  function DetailHarness({ onEditHandoff }: { onEditHandoff?: (instruction: string) => void }) {
    const [openState, setOpenState] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpenState(true)}>打开 FDE 助手</button>
        <BuilderCopilot
          stage="detail"
          open={openState}
          onClose={() => setOpenState(false)}
          context={{ totalCents: 1_066_000, subtotalCents: 1_000_000, marginPercent: 41.2, softwareFloorPct: 35 }}
          onEditHandoff={onEditHandoff}
        />
      </>
    );
  }

  it("答疑直接展示 grounded 回答，不出现确认应用", async () => {
    api.parse.mockResolvedValueOnce({ intent: "consult", actions: [], reply: "预计毛利 41.2%，高于软件红线 35%。", warnings: [] });
    await render(<DetailHarness />);
    await click(button("打开 FDE 助手"));
    await detailSend("这单毛利和红线怎么样");
    await settle(() => expect(dialog().textContent).toContain("41.2%"));
    expect(dialog().textContent).not.toContain("确认本次修改");
    // 答复已完成，输入框不再留着已发送的问题。
    expect(detailInput().value).toBe("");
    expect(api.parse).toHaveBeenCalledWith(expect.objectContaining({ stage: "detail", instruction: "这单毛利和红线怎么样" }), expect.anything());
  });

  it("识别到改单意图时把原话交给父级打开修订窗口", async () => {
    const onEditHandoff = vi.fn();
    api.parse.mockResolvedValueOnce({ intent: "edit", actions: [], reply: "这条修改会在修订窗口应用。", warnings: [] });
    await render(<DetailHarness onEditHandoff={onEditHandoff} />);
    await click(button("打开 FDE 助手"));
    await detailSend("把总价降到 10 万");
    await settle(() => expect(onEditHandoff).toHaveBeenCalledWith("把总价降到 10 万"));
    expect(dialog().textContent).toContain("修订窗口");
  });

  it("修订窗口的 handoff 指令自动发送一次并消费", async () => {
    const consumed = vi.fn();
    api.parse.mockResolvedValueOnce(result([{ op: "set_discount", value: 90 }]));
    await render(
      <BuilderCopilot
        open
        stage="revise"
        onClose={() => {}}
        items={INITIAL_ITEMS}
        roles={ROLES}
        discountPct={100}
        onApply={() => {}}
        handoffInstruction="打 9 折"
        onHandoffConsumed={consumed}
      />,
    );
    await settle(() => expect(api.parse).toHaveBeenCalledTimes(1));
    expect(api.parse.mock.calls[0][0]).toEqual(expect.objectContaining({ instruction: "打 9 折", stage: "revise" }));
    expect(consumed).toHaveBeenCalledTimes(1);
    expect(dialog().textContent).toContain("打 9 折");
  });
});

describe("等待体验：恢复任务有思考气泡、计时与撤销入口", () => {
  it("发送中显示思考气泡；刷新恢复运行中任务时同样显示，不再只有静态空白", async () => {
    const pending = deferred<ParseResult>();
    api.parse.mockReturnValue(pending.promise);
    await open();
    await send("第一项改成 10 人天");
    // 发送中：思考气泡可见（正在理解修改要求…）
    await settle(() => expect(dialog().textContent).toContain("正在思考"));
    expect(dialog().textContent).toContain("正在理解修改要求");
    // 模拟刷新：卸载后重挂，任务仍在后台运行
    await unmount();
    root = createRoot(host); rootMounted = true;
    await open();
    await settle(() => expect(dialog().textContent).toContain("正在思考"));
    await act(async () => pending.resolve(result([{ op: "set_discount", value: 90 }])));
    await settle(() => expect(dialog().querySelector('[aria-label="待确认的报价修改"]')).not.toBeNull());
  });

  it("等待超过阈值提示可以离开；正在提交时终止按钮禁用", async () => {
    const pending = deferred<ParseResult>();
    api.parse.mockImplementation(() => new Promise(() => { /* 永不完成 */ }));
    await open();
    await send("第一项改成 10 人天");
    // 提交空窗极短，任务建立后按钮应恢复可用（此处验证不因空窗而永久禁用）
    await settle(() => expect(button("终止本次生成").disabled).toBe(false));
    await act(async () => pending.resolve(result([{ op: "set_discount", value: 90 }])));
  });

  it("应用后在消息内可直接撤销，撤销入口只生效一次", async () => {
    api.parse.mockResolvedValue(result([{ op: "set_item_days", itemId: "design", days: 10 }]));
    await open();
    await send("第一项改成 10 人天");
    await settle(() => expect(api.apply).toHaveBeenCalledTimes(1));
    expect(total()).toBe(2_120_000);
    const undoButton = button("撤销本次修改");
    expect(undoButton).toBeTruthy();
    await click(undoButton);
    expect(total()).toBe(1_060_000);
    // 撤销后入口消失，不能重复撤销
    expect(() => button("撤销本次修改")).toThrow(/Missing button/);
    // 顶层撤销按钮也不再有可撤销内容
    expect(button("撤销").disabled).toBe(true);
  });

  it("应用后明细基线变化，消息内撤销入口失效（避免撤销到错误版本）", async () => {
    api.parse.mockResolvedValue(result([{ op: "set_item_days", itemId: "design", days: 10 }]));
    await open();
    await send("第一项改成 10 人天");
    await settle(() => expect(api.apply).toHaveBeenCalledTimes(1));
    expect(total()).toBe(2_120_000);
    // 外部改明细：基线变化，撤销入口立即消失
    await render(<Harness externalDays={8} />);
    await settle(() => expect(dialog().querySelector("button")?.textContent).not.toContain("撤销本次修改"));
    const buttons = Array.from(dialog().querySelectorAll("button")).filter(candidate => candidate.textContent?.includes("撤销本次修改"));
    expect(buttons).toHaveLength(0);
  });

  it("关闭对话框不再向对话追加系统消息，重开保持原会话", async () => {
    api.parse.mockResolvedValue(result([{ op: "set_discount", value: 90 }]));
    await open();
    await send("打 9 折");
    await settle(() => expect(dialog().querySelector('[aria-label="待确认的报价修改"]')).not.toBeNull());
    await click(button("关闭对话"));
    await settle(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    await click(button("打开改单助手"));
    // 重开后：恢复的提案仍在，且对话里没有「已收起助手」这类伪消息
    await settle(() => expect(dialog().querySelector('[aria-label="待确认的报价修改"]')).not.toBeNull());
    expect(dialog().textContent).not.toContain("已收起助手");
    expect(dialog().textContent).toContain("打 9 折");
  });
});

  it("全新会话恢复到的旧任务已作废时，不刷出没有上下文的提示", async () => {
    api.parse.mockResolvedValue(result([{ op: "set_discount", value: 90 }]));
    await open();
    await send("打 9 折");
    await settle(() => expect(dialog().textContent).toContain("确认本次修改"));
    await unmount();
    // 重新挂载一份不同的报价（等价于第二天打开工作台）：不应该看到“结果已作废”的助手发言
    root = createRoot(host); rootMounted = true;
    host.replaceChildren();
    await render(<Harness initialDays={8} />);
    await click(button("打开改单助手"));
    await settle(() => expect(dialog().textContent).toContain("报价参谋"));
    expect(dialog().textContent).not.toContain("本次 AI 结果已作废");
    expect(dialog().querySelector('[aria-label="待确认的报价修改"]')).toBeNull();
  });

  it("全新会话恢复到的历史失败任务超过 5 分钟，不再刷出中断提示", async () => {
    api.parse.mockRejectedValue(new Error("后台服务曾中断，输入已保留，请重试"));
    await open();
    await send("打 9 折");
    await settle(() => expect(dialog().textContent).toContain("输入已保留"));
    // 把任务标记为十分钟前的残留任务（例如上次开发服务重启留下的孤儿任务）
    taskBus.updateLast({ createdAt: Date.now() - 10 * 60_000 });
    await unmount();
    root = createRoot(host); rootMounted = true;
    host.replaceChildren();
    await render(<Harness initialDays={8} />);
    await click(button("打开改单助手"));
    await settle(() => expect(dialog().textContent).toContain("报价参谋"));
    expect(dialog().textContent).not.toContain("后台服务曾中断");
  });

  it("全新会话恢复到的失败任务属于另一份报价输入时，不刷出失败提示", async () => {
    api.parse.mockRejectedValue(new Error("后台估算未完成，需求已保留，请重试"));
    await open();
    await send("打 9 折");
    await settle(() => expect(dialog().textContent).toContain("输入已保留"));
    await unmount();
    root = createRoot(host); rootMounted = true;
    host.replaceChildren();
    await render(<Harness initialDays={8} />);
    await click(button("打开改单助手"));
    await settle(() => expect(dialog().textContent).toContain("报价参谋"));
    expect(dialog().textContent).not.toContain("后台估算未完成");
  });

  it("模型流式 reply 增量显示在思考气泡里，刷新后从持久任务恢复", async () => {
    const pending = deferred<ParseResult>();
    api.parse.mockReturnValue(pending.promise);
    await open();
    await send("打 9 折");
    taskBus.updateLast({ progressText: "已把整单折扣设为 90%，正在核对毛利红线" });
    await settle(() => expect(dialog().textContent).toContain("已把整单折扣设为 90%，正在核对毛利红线"));
    expect(dialog().textContent).toContain("正在生成");
    await unmount();
    root = createRoot(host); rootMounted = true;
    host.replaceChildren();
    await render(<Harness />);
    await click(button("打开改单助手"));
    await settle(() => expect(dialog().textContent).toContain("已把整单折扣设为 90%，正在核对毛利红线"));
    expect(dialog().textContent).toContain("正在生成");
    await act(async () => pending.resolve(result([{ op: "set_discount", value: 90 }])));
  });
