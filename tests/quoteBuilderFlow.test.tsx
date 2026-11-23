// @vitest-environment happy-dom
import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { builderItemsToProjectConfig, computeBuilderQuote, DEFAULT_TAX_CONFIG, type BuilderItem } from "../contracts/builder";
import { computeQuote, defaultPriceBookRules } from "../contracts/quote";
import type { BuilderEstimateResult } from "../contracts/quoteBuilderEstimate";
import { listQuoteDrafts, readQuoteDraft, writeQuoteDraft } from "../src/lib/quoteDraft";
import { quoteEstimateJobKey, writeEstimateJobRef } from "../src/lib/quoteEstimateJob";

const api = vi.hoisted(() => ({
  estimate: vi.fn(), recognize: vi.fn(), optimize: vi.fn(), create: vi.fn(),
  navigate: vi.fn(), invalidate: vi.fn(), catalogs: { data: [] as unknown[], isLoading: false, error: null as Error | null },
  searchParams: new URLSearchParams(), projectDetail: null as { project: { customerGroupId: number | null }; customerName: string } | null,
}));
vi.mock("react-router", () => ({ useNavigate: () => api.navigate, useSearchParams: () => [api.searchParams, vi.fn()] }));
vi.mock("../src/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 1, username: "tester", displayName: "测试", role: "admin" } }) }));
vi.mock("../src/components/quote/BuilderCopilot", () => ({
  BuilderCopilot: ({ open, onClose }: { open: boolean; onClose: () => void }) => open ? (
    <div role="dialog" aria-label="报价参谋测试"><button type="button" onClick={onClose}>关闭参谋测试</button></div>
  ) : null,
}));
vi.mock("../src/components/quote/WorkBlockLibrary", () => ({ WorkBlockLibrary: () => null }));
vi.mock("../src/providers/trpc", async () => {
  const { quoteAiTaskMock } = await import("./helpers/quoteAiTaskMock");
  const aiTasks = quoteAiTaskMock({ optimize: api.optimize, recognize: api.recognize, advice: async () => ({ sentences: [], source: "rule" }) });
  return ({
  trpc: {
    quoteConfirmation: {
      feishuStatus: { useQuery: () => ({ data: null, isPending: false, error: null, refetch: vi.fn() }) },
      sendFeishu: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
    },
    useUtils: () => ({
      quote: { list: { invalidate: api.invalidate } },
      client: {
        quote: {
          estimateBuilderWithAi: { mutate: api.estimate },
          estimateJobs: {
            start: { mutate: async (input: unknown, options: unknown) => {
              try { return { status: "succeeded", attempt: 1, result: await api.estimate(input, options), error: null }; }
              catch (error) { return { status: "failed", attempt: 1, result: null, error: (error as Error).message, questions: (error as { questions?: string[] }).questions ?? [] }; }
            } },
            get: { query: vi.fn() }, cancel: { mutate: vi.fn(async () => ({ status: "cancelled" })) },
          },
          aiTasks,
          recognizeRequirement: { mutate: api.recognize },
          copilotParse: { mutate: vi.fn() },
        },
      },
    }),
    project: {
      get: { useQuery: () => ({ data: api.projectDetail, isPending: false, error: null }) },
    },
    quote: {
      catalogs: { list: { useQuery: () => ({ ...api.catalogs, refetch: vi.fn() }) } },
      customerOptions: { useQuery: () => ({ data: [], isPending: false, error: null }) },
      estimateBuilderWithAi: { useMutation: () => ({ mutateAsync: api.estimate }) },
      recognizeRequirement: { useMutation: () => ({ mutateAsync: api.recognize }) },
      optimizeWithAi: { useMutation: () => ({ mutateAsync: api.optimize, isPending: false }) },
      adviceNarrative: { useMutation: () => ({ mutateAsync: vi.fn(async () => ({ sentences: [], source: "rule" })) }) },
      create: { useMutation: (options: { onSuccess?: (result: { quote: { id: number } }) => void }) => ({
        isPending: false,
        mutate: (input: unknown) => { api.create(input); options.onSuccess?.({ quote: { id: 99 } }); },
      }) },
    },
  },
}); });


import QuoteBuilder from "../src/pages/QuoteBuilder";
import { BuilderPanel } from "../src/components/quote/BuilderPanel";
import { AppProviders } from "./support/AppProviders";

const rules = defaultPriceBookRules();
rules.laborRoles = [
  { key: "solution_architect", name: "解决方案架构师", dailyRate: 2000, costDailyRate: 1000 },
  { key: "developer", name: "开发工程师", dailyRate: 1200, costDailyRate: 500 },
];
const roles = rules.laborRoles.map(role => ({ id: role.key, name: role.name, pricePerDay: role.dailyRate, costPerDay: role.costDailyRate }));
const item = (id: string, patch: Partial<BuilderItem> = {}): BuilderItem => ({ id, kind: "custom", name: "方案设计", note: "交付系统设计方案", roleId: "solution_architect", taxCategory: "service_6", days: 5, factor: 1, headcount: 0, months: 0, extraCost: 0, discountPct: null, ...patch });
/** 估算结果明细：除通用 BuilderItem 字段外，factor 在契约里固定为字面量 1。 */
const estimateItem = (id: string, patch: Partial<BuilderItem> = {}): BuilderEstimateResult["items"][number] => ({ ...item(id), ...patch, factor: 1, discountPct: null, priceOverride: null });
const estimateResult = (): BuilderEstimateResult => ({
  estimateId: "estimate-fixture-run-1",
  memoryReferences: [],
  calibration: {
    status: "not_calibrated", reason: "样本不足，未应用校准", profileKey: null, version: null,
    sampleCount: 0, independentQuotes: 0, boost: 1, uncalibratedDays: 13, adjustedDays: 13, adjustments: [],
  },
  priceBookId: 7, priceBookVersion: 3, priceBookHash: "book-hash-7",
  title: "企业知识库建设项目报价", summary: "包含方案设计、知识库开发与系统交付。",
  // 估算结果的明细契约把 factor 定为字面量 1（z.literal(1)），夹具用同一默认值再按补丁覆盖。
  items: [estimateItem("ai-1"), estimateItem("ai-2", { name: "知识库开发", roleId: "developer", days: 8 })],
  assumptions: ["按单一知识库、标准企业微信接口估算。"],
  questions: ["请确认现有文档数量。"], evidence: [{ itemId: "ai-1", quote: "客户需要一个企业知识库" }, { itemId: "ai-2", quote: "客户需要一个企业知识库" }],
});
let host: HTMLDivElement;
let root: Root;

async function render(node: ReactNode) { await act(async () => { root.render(<AppProviders>{node}</AppProviders>); }); }
function getLabel<T extends Element = HTMLInputElement>(label: string): T {
  const found = host.querySelector(`[aria-label="${label}"]`);
  if (!found) throw new Error(`Missing element: ${label}`);
  return found as T;
}
function button(text: string): HTMLButtonElement {
  // 按钮文案可带计数后缀（如「撤销上一步（3）」），按前缀匹配并要求唯一。
  const found = Array.from(document.querySelectorAll("button")).filter(candidate => (candidate.textContent?.trim() ?? "").startsWith(text));
  if (found.length !== 1) throw new Error(`Missing or ambiguous button: ${text} (matched ${found.length})`);
  return found[0];
}
function tabButton(labelPrefix: string): HTMLButtonElement {
  const list = host.querySelector('[role="tablist"]');
  const found = Array.from(list?.querySelectorAll("button") ?? []).find(candidate => candidate.textContent?.trim().startsWith(labelPrefix));
  if (!found) throw new Error(`Missing tab: ${labelPrefix}`);
  return found as HTMLButtonElement;
}
async function click(element: Element) { await act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); }
async function fill(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    // 按 tagName 判断而不是 instanceof：happy-dom 下跨实例 instanceof 不可靠。
    const isTextarea = element.tagName === "TEXTAREA";
    const prototype = isTextarea ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function settle(check: () => void) {
  await vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); check(); }, { timeout: 3000, interval: 10 });
}
async function upload(file: File) {
  const input = getLabel<HTMLInputElement>("上传需求材料");
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
}
async function startText() {
  await fill(host.querySelector("textarea")!, "客户需要一个企业知识库，并接入企业微信，部署在客户服务器上。");
  await click(button("估算工作量与报价"));
  await settle(() => expect(host.querySelector('[data-testid="quote-estimate-summary"]')).not.toBeNull());
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  // useCountUp 依赖时间戳计算动画进度：传真实时间而非 0，否则动画永远停在起点、数字不更新。
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0));
  Element.prototype.scrollIntoView = vi.fn();
  api.catalogs.data = [{ id: 7, version: 3, status: "active", contentHash: "book-hash-7", rulesJson: rules }];
  api.catalogs.isLoading = false; api.catalogs.error = null;
  api.searchParams = new URLSearchParams();
  api.projectDetail = null;
  api.estimate.mockImplementation(async () => estimateResult());
  api.recognize.mockResolvedValue({ text: "客户需要一个企业知识库，并接入企业微信。", parserType: "image_ocr", requiresReview: false, truncated: false });
  api.invalidate.mockResolvedValue(undefined);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

describe("需求到可编辑报价的完整交互", () => {
  it("逐项人力配置即时计算工期，切换面板后保留，恢复默认后回到一人", async () => {
    await render(<QuoteBuilder />); await startText();
    const total = getLabel("预估含税总价").textContent;
    await click(tabButton("工期测算"));
    expect(getLabel("测算总工期").textContent).toBe("13");
    expect(getLabel("排期总工作量").textContent).toBe("13");
    await fill(getLabel("第 1 项排期人数"), "2");
    expect(getLabel("测算总工期").textContent).toBe("11");
    expect(getLabel("第 1 项测算工作日").textContent).toBe("3");
    expect(getLabel("第 2 项测算工作日").textContent).toBe("8");
    expect(getLabel("预估含税总价").textContent).toBe(total);
    await click(tabButton("报价建议"));
    await click(tabButton("工期测算"));
    expect((getLabel("第 1 项排期人数") as HTMLInputElement).value).toBe("2");
    await click(button("恢复默认"));
    expect((getLabel("第 1 项排期人数") as HTMLInputElement).value).toBe("1");
    expect(getLabel("测算总工期").textContent).toBe("13");
  });

  it("驻场显示约定人数和固定周期", async () => {
    await render(<BuilderPanel roles={roles} priceBookId={7} initialItems={[item("outsourcing", { kind: "outsourcing", headcount: 2, months: 2, days: 0 })]} />);
    await click(tabButton("工期测算"));
    expect(getLabel("排期总工作量").textContent).toBe("80");
    expect(getLabel("测算总工期").textContent).toBe("40");
    expect(host.querySelector('[aria-label="第 1 项排期人数"]')).toBeNull();
    expect(host.textContent).toContain("驻场约定");
  });

  it("参谋入口独立于明细编辑操作，按需打开并可关闭", async () => {
    await render(<BuilderPanel roles={roles} priceBookId={7} initialItems={[item("manual")]} onSendToQuote={vi.fn()} />);
    expect(host.querySelector('[aria-label="可编辑报价明细"] [aria-label="打开报价参谋"]')).toBeNull();
    expect(host.querySelector('[aria-label="报价参谋测试"]')).toBeNull();
    await click(getLabel("打开报价参谋"));
    expect(host.querySelector('[aria-label="报价参谋测试"]')).not.toBeNull();
    await click(button("关闭参谋测试"));
    expect(host.querySelector('[aria-label="报价参谋测试"]')).toBeNull();
  });

  it("修订参谋受外层操作栏控制，进入编辑时保持关闭，关闭后可重开", async () => {
    function ControlledRevision() {
      const [open, setOpen] = useState(false);
      return <>
        <button type="button" onClick={() => setOpen(true)}>打开修订参谋</button>
        <BuilderPanel roles={roles} priceBookId={7} initialItems={[item("revision")]} assistantStage="revise" copilotOpen={open} onCopilotOpenChange={setOpen} />
      </>;
    }
    await render(<ControlledRevision />);
    expect(host.querySelector('[aria-label="报价参谋测试"]')).toBeNull();
    expect(host.querySelector('[aria-label="打开报价参谋"]')).toBeNull();
    await click(button("打开修订参谋"));
    expect(host.querySelector('[aria-label="报价参谋测试"]')).not.toBeNull();
    await click(button("关闭参谋测试"));
    await click(button("打开修订参谋"));
    expect(host.querySelector('[aria-label="报价参谋测试"]')).not.toBeNull();
  });

  it("报价建议用文字区分核算状态，金额与当前明细同步", async () => {
    await render(<QuoteBuilder />);
    await startText();
    // 报价建议在明细下方 Tab（工期测算/估算说明/报价建议），断言前先切到该 Tab；价格核算已改成明细表正下方的控制条。
    await click(tabButton("报价建议"));
    const adviceText = () => getLabel<HTMLElement>("报价建议").textContent ?? "";
    expect(adviceText()).toContain("当前未税报价");
    expect(adviceText()).toContain("达到团队毛利底线");
    expect(adviceText()).toContain("当前未税议价空间");
    const before = adviceText();
    await fill(getLabel<HTMLInputElement>("第 1 项人天"), "20");
    // 明细变化后金额同步更新；断言时重新取当前 Tab 面板，避免依赖已卸载的节点。
    const advice = getLabel<HTMLElement>("报价建议");
    expect(adviceText()).not.toBe(before);
    expect(advice.querySelector("details")?.open).toBe(false);
    expect(adviceText()).toContain("未税底价 = 已录入成本");
  });

  it.each([undefined, { getRandomValues: (bytes: Uint8Array) => { for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256); return bytes; } }])("HTTP without randomUUID renders, uploads materials and estimates: %s", async crypto => {
    vi.stubGlobal("crypto", crypto);
    await render(<QuoteBuilder />);
    expect(host.textContent).toContain("把客户需求交给 AI");
    await upload(new File(["客户需要一个企业知识库，并接入企业微信。"], "requirement.txt", { type: "text/plain" }));
    await settle(() => expect(host.textContent).toContain("requirement.txt"));
    await settle(() => expect(host.textContent).toContain("材料已读取"));
    await click(button("估算工作量与报价"));
    await settle(() => expect(host.querySelector('[data-testid="quote-estimate-summary"]')).not.toBeNull());
    expect(host.querySelector('[aria-label="可编辑报价明细"]')).not.toBeNull();
  });

  it("空态只有需求入口，不显示空表、原文和专业仪表盘", async () => {
    await render(<QuoteBuilder />);
    expect(host.textContent).toContain("把客户需求交给 AI");
    expect(host.querySelector('[aria-label="可编辑报价明细"]')).toBeNull();
    expect(host.querySelector('[aria-label="需求材料原文"]')).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).not.toMatch(/AI 整理需求（可选）|应用建议到表单|内部总成本|价目表已变化/);
    expect(host.querySelector('[aria-label="报价步骤"] [aria-current="step"]')?.textContent).toContain("提供需求");
  });

  it("手动添加明细后自动收起需求输入，把首屏让给金额与明细", async () => {
    await render(<QuoteBuilder />);
    await click(button("展开价目表"));
    await click(button("手动添加一项"));
    await settle(() => expect(host.querySelector('[aria-label="可编辑报价明细"]')).not.toBeNull());
    expect(host.textContent).not.toContain("把客户需求交给 AI");
    expect(host.textContent).toContain("提供需求");
    expect(getLabel("预估含税总价")).not.toBeNull();
  });

  it("文字需求直接生成可改明细，修改后以相同金额和价目表保存", async () => {
    await render(<QuoteBuilder />); await startText();
    expect(host.querySelector('[aria-label="报价步骤"] [aria-current="step"]')?.textContent).toContain("核对报价");
    expect(api.estimate).toHaveBeenCalledWith(expect.objectContaining({ priceBookId: 7 }), expect.objectContaining({ signal: expect.anything() }));
    expect(getLabel<HTMLSelectElement>("第 1 项负责角色").selectedOptions[0].textContent).toBe("解决方案架构师");
    expect(host.textContent).not.toContain("solution_architect");
    expect(getLabel("预估含税总价").textContent).toContain("20,776");
    // 工期测算区块已改为明细下方 Tab 的首个面板（不再有折叠 summary）。
    await click(tabButton("工期测算"));
    expect((getLabel("第 1 项排期人数") as HTMLInputElement).value).toBe("1");
    expect(getLabel("测算总工期").textContent).toBe("13");
    await fill(getLabel("第 1 项人天"), "10");
    await settle(() => expect(getLabel("预估含税总价").textContent).toContain("31,376"));
    await click(button("保存并预览报价单"));
    const labels = Array.from(document.querySelectorAll("label"));
    const customer = labels.find(label => label.textContent === "客户名称")!.querySelector("input")!;
    const title = labels.find(label => label.textContent === "报价标题")!.querySelector("input")!;
    expect(title.value).toBe("企业知识库建设项目报价");
    await fill(customer, "测试客户");
    await click(button("确认保存"));
    const saved = api.create.mock.calls[0][0];
    expect(saved.priceBookId).toBe(7);
    expect(saved.config.mixedItems[0].days).toBe(10);
    expect(computeQuote(saved.config, rules, 3).totals.totalCents).toBe(3_137_600);
    expect(api.navigate).toHaveBeenCalledWith("/quotes/99");
  });

  it("从项目详情进入时自动带出项目客户并落项目关联", async () => {
    api.searchParams = new URLSearchParams("projectId=5");
    api.projectDetail = { project: { customerGroupId: 12 }, customerName: "联想中国" };
    await render(<QuoteBuilder />); await startText();
    await click(button("保存并预览报价单"));
    const labels = Array.from(document.querySelectorAll("label"));
    const customer = labels.find(label => label.textContent === "客户名称")!.querySelector("input")!;
    expect(customer.value).toBe("联想中国");
    await click(button("确认保存"));
    const saved = api.create.mock.calls[0][0];
    expect(saved.customerName).toBe("联想中国");
    expect(saved.customerGroupId).toBe(12);
    expect(saved.projectId).toBe(5);
  });

  it("上传图片只读取材料，点估算后才生成明细，原文只在展开材料时出现", async () => {
    await render(<QuoteBuilder />);
    await upload(new File(["synthetic-image"], "聊天截图.png", { type: "image/png" }));
    await settle(() => expect(host.textContent).toContain("材料已读取"));
    expect(api.recognize).toHaveBeenCalledWith({ fileName: "聊天截图.png", dataBase64: expect.any(String) }, expect.objectContaining({ signal: expect.anything() }));
    expect(api.estimate).not.toHaveBeenCalled();
    const originalBefore = getLabel<HTMLTextAreaElement>("需求材料原文");
    expect(originalBefore.closest("details")?.open).toBe(false);
    await click(button("估算工作量与报价"));
    await settle(() => expect(host.querySelector('[data-testid="quote-estimate-summary"]')).not.toBeNull());
    expect(api.estimate).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[aria-label="需求材料原文"]')).toBeNull();
    await click(button("补充需求"));
    const original = getLabel<HTMLTextAreaElement>("需求材料原文");
    expect(original.closest("details")?.open).toBe(false);
    expect(host.textContent).not.toMatch(/image_ocr|image_vision|识别置信度|已识别.*字/);
  });

  it("直接粘贴截图只读取材料，估算期间仍可编辑且不会重复提交", async () => {
    let finish!: (result: BuilderEstimateResult) => void;
    api.estimate.mockImplementation(() => new Promise<BuilderEstimateResult>(resolve => { finish = resolve; }));
    await render(<QuoteBuilder />);
    const textarea = host.querySelector("textarea")!;
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { files: [new File(["paste"], "", { type: "image/png" })] } });
    await act(async () => { textarea.dispatchEvent(paste); });
    await settle(() => expect(api.recognize).toHaveBeenCalledTimes(1));
    expect(api.recognize.mock.calls[0][0].fileName).toBe("聊天截图.png");
    expect(api.estimate).not.toHaveBeenCalled();
    await settle(() => expect(host.textContent).toContain("材料已读取"));
    await click(button("估算工作量与报价"));
    await settle(() => expect(api.estimate).toHaveBeenCalledTimes(1));
    expect(host.querySelector("textarea")!.disabled).toBe(false);
    expect(button("正在估算工作量").disabled).toBe(true);
    await act(async () => {
      host.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    });
    expect(api.estimate).toHaveBeenCalledTimes(1);
    await act(async () => finish(estimateResult()));
    await settle(() => expect(host.querySelector('[data-testid="quote-estimate-summary"]')).not.toBeNull());
  });

  it("估算期间可以继续补充需求，完成后提示用最新内容重新估算", async () => {
    let finish!: (result: BuilderEstimateResult) => void;
    api.estimate.mockImplementationOnce(() => new Promise<BuilderEstimateResult>(resolve => { finish = resolve; }));
    await render(<QuoteBuilder />);
    const textarea = host.querySelector("textarea")!;
    await fill(textarea, "客户需要一个企业知识库。");
    await click(button("估算工作量与报价"));
    await settle(() => expect(api.estimate).toHaveBeenCalledTimes(1));
    expect(textarea.disabled).toBe(false);
    await fill(textarea, "客户需要一个企业知识库，并补充权限控制和操作培训。");
    expect(api.estimate).toHaveBeenCalledTimes(1);
    await act(async () => finish(estimateResult()));
    await settle(() => expect(host.textContent).toContain("估算期间需求有更新"));
    expect(api.estimate.mock.calls[0][0].requirement).toBe("客户需要一个企业知识库。");
  });

  it("Chrome 粘贴截图只有 items 没有 files，或在页面任意位置粘贴都能加入材料", async () => {
    await render(<QuoteBuilder />);
    // 模拟真实浏览器截图粘贴：files 为空，只有 items.getAsFile()
    const file = new File(["screenshot"], "image.png", { type: "image/png" });
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: { files: [], items: [{ kind: "file", type: "image/png", getAsFile: () => file }] },
    });
    await act(async () => { document.body.dispatchEvent(paste); });
    await settle(() => expect(api.recognize).toHaveBeenCalledTimes(1));
    expect(api.recognize.mock.calls[0][0].fileName).toBe("image.png");
    await settle(() => expect(host.textContent).toContain("材料已读取"));
    await click(button("估算工作量与报价"));
    await settle(() => expect(host.querySelector('[data-testid="quote-estimate-summary"]')).not.toBeNull());
  });

  it("AI 失败保留附件，重试成功且不向用户暴露 JSON 异常", async () => {
    api.estimate.mockRejectedValueOnce(new Error("Failed to execute 'json' on 'Response': Unexpected end of JSON input"));
    await render(<QuoteBuilder />);
    await upload(new File(["客户需要一个企业知识库"], "需求.md", { type: "text/markdown" }));
    await settle(() => expect(host.textContent).toContain("需求.md"));
    await click(button("估算工作量与报价"));
    await settle(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain("连接中断"));
    expect(host.textContent).toContain("需求.md");
    expect(host.textContent).not.toContain("Unexpected end");
    await click(button("估算工作量与报价"));
    await settle(() => expect(host.querySelector('[data-testid="quote-estimate-summary"]')).not.toBeNull());
    expect(api.recognize).toHaveBeenCalledTimes(1);
    expect(api.estimate).toHaveBeenCalledTimes(2);
  });

  it("AI 追问时就地给出逐条补充入口，答复只进结构化记录不改需求原文", async () => {
    api.estimate.mockRejectedValueOnce(Object.assign(new Error("请补齐影响报价的信息后重新估算"), {
      questions: ["现有文档总量是多少？", "权限控制到什么粒度？"],
    }));
    await render(<QuoteBuilder />);
    const requirement = host.querySelector("textarea")!;
    await fill(requirement, "客户需要一个内部知识库问答系统。");
    await click(button("估算工作量与报价"));
    await settle(() => expect(host.querySelector('[aria-label="AI 追问补充"]')).not.toBeNull());
    expect(host.querySelector('[aria-label="AI 追问补充"]')?.textContent).toContain("现有文档总量是多少？");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).not.toContain("先写回需求框");
    await fill(getLabel("第 1 项补充"), "约 300 份 Word/PDF，含 20 份扫描件。");
    await fill(getLabel("第 2 项补充"), "按部门和文档两级授权。");
    await fill(getLabel("其他补充"), "希望 3 周内上线。");
    await click(button("按现有信息先估算"));
    await settle(() => expect(api.estimate).toHaveBeenCalledTimes(2));
    const second = api.estimate.mock.calls[1][0] as {
      requirement: string; provisional?: boolean; clarificationAnswers?: Array<{ question: string; answer: string }>;
    };
    expect(second.requirement).toBe("客户需要一个内部知识库问答系统。");
    expect(second.provisional).toBe(true);
    expect(second.clarificationAnswers).toEqual([
      { question: "现有文档总量是多少？", answer: "约 300 份 Word/PDF，含 20 份扫描件。" },
      { question: "权限控制到什么粒度？", answer: "按部门和文档两级授权。" },
      { question: "其他补充", answer: "希望 3 周内上线。" },
    ]);
    await settle(() => expect(host.querySelector('[data-testid="quote-estimate-summary"]')).not.toBeNull());
    expect(host.querySelector('[aria-label="AI 追问补充"]')).toBeNull();
  });

  it("追问后可直接按现有信息估算，不强制填写待确认", async () => {
    api.estimate.mockRejectedValueOnce(Object.assign(new Error("请补齐影响报价的信息后重新估算"), {
      questions: ["现有文档总量是多少？"],
    }));
    await render(<QuoteBuilder />);
    await fill(host.querySelector("textarea")!, "客户需要一个内部知识库问答系统。");
    await click(button("估算工作量与报价"));
    await settle(() => expect(host.querySelector('[aria-label="AI 追问补充"]')).not.toBeNull());
    await click(button("按现有信息先估算"));
    await settle(() => expect(api.estimate).toHaveBeenCalledTimes(2));
    const second = api.estimate.mock.calls[1][0] as { provisional?: boolean; clarificationAnswers?: unknown };
    expect(second.provisional).toBe(true);
    expect(second.clarificationAnswers).toBeUndefined();
    await settle(() => expect(host.querySelector('[data-testid="quote-estimate-summary"]')).not.toBeNull());
  });

  it("识别失败保留文件，可直接重读重试而无需再次上传", async () => {
    api.recognize.mockRejectedValueOnce(new Error("Failed to execute 'json' on 'Response'"));
    await render(<QuoteBuilder />);
    await upload(new File(["screenshot"], "待重试截图.png", { type: "image/png" }));
    await settle(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain("连接中断"));
    expect(host.textContent).toContain("待重试截图.png");
    expect(api.estimate).not.toHaveBeenCalled();
    expect(button("重新读取并估算").disabled).toBe(false);
    await click(button("重新读取并估算"));
    await settle(() => expect(host.querySelector('[data-testid="quote-estimate-summary"]')).not.toBeNull());
    expect(api.recognize).toHaveBeenCalledTimes(2);
    expect(api.recognize.mock.calls[1][0]).toEqual(api.recognize.mock.calls[0][0]);
  });

  it("新增材料识别失败后重试，会与已有材料一起完整估算，不丢上一份", async () => {
    const recognized = (text: string) => ({ text, parserType: "text", requiresReview: false, truncated: false });
    api.recognize.mockResolvedValueOnce(recognized("旧材料：企业知识库建设。"));
    await render(<QuoteBuilder />);
    await upload(new File(["old"], "旧需求.md", { type: "text/markdown" }));
    await settle(() => expect(host.textContent).toContain("材料已读取"));
    await click(button("估算工作量与报价"));
    await settle(() => expect(host.querySelector('[data-testid="quote-estimate-summary"]')).not.toBeNull());
    await click(button("补充需求"));
    api.recognize.mockRejectedValueOnce(new Error("Failed to fetch"));
    await upload(new File(["new"], "新需求.md", { type: "text/markdown" }));
    await settle(() => expect(button("重新读取并估算").disabled).toBe(false));
    expect(host.textContent).toContain("新需求.md");
    api.recognize.mockResolvedValueOnce(recognized("新材料：需要为团队做技术培训。"));
    await click(button("重新读取并估算"));
    await settle(() => expect(api.estimate).toHaveBeenCalledTimes(2));
    expect(api.estimate.mock.calls[1][0].requirement).toContain("旧材料：企业知识库建设。");
    expect(api.estimate.mock.calls[1][0].requirement).toContain("新材料：需要为团队做技术培训。");
  });

  it("多份图片材料累积，点估算时一次性读取全部材料", async () => {
    const recognized = (text: string) => ({ text, parserType: "image_vision", requiresReview: false, truncated: false });
    api.recognize.mockResolvedValueOnce(recognized("第一份：知识库问答需求。"));
    await render(<QuoteBuilder />);
    await upload(new File(["one"], "需求一.png", { type: "image/png" }));
    await settle(() => expect(host.textContent).toContain("材料已读取"));
    await click(button("估算工作量与报价"));
    await settle(() => expect(host.querySelector('[data-testid="quote-estimate-summary"]')).not.toBeNull());
    expect(api.estimate.mock.calls[0][0].requirement).toContain("第一份：知识库问答需求。");
    await click(button("补充需求"));
    api.recognize.mockResolvedValueOnce(recognized("第二份：追加培训需求。"));
    await upload(new File(["two"], "需求二.png", { type: "image/png" }));
    await settle(() => expect(host.textContent).toContain("材料已更新"));
    await click(button("重新估算并更新明细"));
    await settle(() => expect(api.estimate).toHaveBeenCalledTimes(2));
    expect(api.estimate.mock.calls[1][0].requirement).toContain("第一份：知识库问答需求。");
    expect(api.estimate.mock.calls[1][0].requirement).toContain("第二份：追加培训需求。");
    expect(host.textContent).toContain("需求一.png 等 2 份材料");
  });

  it("估算进行中追加的材料会排队，本轮结束后自动读取，再手动重新评估", async () => {
    let finish!: (result: BuilderEstimateResult) => void;
    api.estimate.mockImplementationOnce(() => new Promise<BuilderEstimateResult>(resolve => { finish = resolve; }));
    api.recognize.mockImplementation(async ({ fileName }: { fileName: string }) => ({
      text: fileName.includes("一") ? "第一份：知识库需求。" : "第二份：追加审批对接。",
      parserType: "image_vision", requiresReview: false, truncated: false,
    }));
    await render(<QuoteBuilder />);
    await upload(new File(["one"], "需求一.png", { type: "image/png" }));
    await settle(() => expect(host.textContent).toContain("材料已读取"));
    await click(button("估算工作量与报价"));
    await settle(() => expect(api.estimate).toHaveBeenCalledTimes(1));
    const textarea = host.querySelector("textarea")!;
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { files: [new File(["two"], "需求二.png", { type: "image/png" })] } });
    await act(async () => { textarea.dispatchEvent(paste); });
    await settle(() => expect(host.textContent).toContain("已收到 1 份新材料"));
    await act(async () => finish(estimateResult()));
    await settle(() => expect(host.textContent).toContain("材料已更新"));
    expect(api.recognize).toHaveBeenCalledTimes(2);
    expect(api.estimate).toHaveBeenCalledTimes(1);
    await click(button("重新估算并更新明细"));
    await settle(() => expect(api.estimate).toHaveBeenCalledTimes(2));
    expect(api.estimate.mock.calls[1][0].requirement).toContain("第一份：知识库需求。");
    expect(api.estimate.mock.calls[1][0].requirement).toContain("第二份：追加审批对接。");
  });

  it("删除最后一项仍可撤销，恢复该项工作量和说明", async () => {
    await render(<BuilderPanel roles={roles} priceBookId={7} initialItems={[item("last", { name: "最后一项服务", days: 9, note: "已经人工核对过的交付范围" })]} />);
    await click(getLabel("第 1 项更多设置"));
    await click(getLabel("删除第 1 项"));
    expect(host.querySelector('[aria-label="可编辑报价明细"]')).toBeNull();
    expect(button("撤销上一步").disabled).toBe(false);
    await click(button("撤销上一步"));
    expect(getLabel<HTMLInputElement>("第 1 项人天").value).toBe("9");
    expect(getLabel<HTMLInputElement>("第 1 项交付说明").value).toBe("已经人工核对过的交付范围");
  });

  it("生成后改角色、改说明、删除和撤销都作用于同一份明细", async () => {
    await render(<QuoteBuilder />); await startText();
    const select = getLabel<HTMLSelectElement>("第 1 项负责角色");
    await act(async () => { select.value = "developer"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await settle(() => expect(getLabel("预估含税总价").textContent).toContain("16,536"));
    await fill(getLabel("第 1 项交付说明"), "包含接口设计与部署方案");
    expect(getLabel<HTMLInputElement>("第 1 项交付说明").value).toBe("包含接口设计与部署方案");
    await click(getLabel("删除第 1 项"));
    expect(host.querySelectorAll('[aria-label^="报价项 "]')).toHaveLength(1);
    await click(button("撤销上一步"));
    expect(host.querySelectorAll('[aria-label^="报价项 "]')).toHaveLength(2);
    expect(getLabel<HTMLInputElement>("第 1 项交付说明").value).toBe("包含接口设计与部署方案");
  });

  it("整次 AI 加入可以一步撤销，既有明细和折扣得到保留", async () => {
    const onSave = vi.fn();
    await render(<BuilderPanel roles={roles} priceBookId={7} priceBookHash="book-hash-7" initialItems={[item("manual", { name: "已有服务" })]} initialDiscount={90} onSendToQuote={onSave} />);
    await click(button("提供需求")); await startText();
    expect(host.querySelectorAll('[aria-label^="报价项 "]')).toHaveLength(3);
    await click(button("撤销上一步"));
    expect(host.querySelectorAll('[aria-label^="报价项 "]')).toHaveLength(1);
    await click(button("保存并预览报价单"));
    expect(onSave).toHaveBeenCalledWith([expect.objectContaining({ id: "manual", name: "已有服务" })], 90);
  });

  it("重新估算更新同一批 AI 明细，保留手动服务且可撤销恢复人工修改", async () => {
    const onSave = vi.fn();
    await render(<BuilderPanel roles={roles} priceBookId={7} priceBookHash="book-hash-7" initialItems={[item("manual", { name: "原有手动服务" })]} onSendToQuote={onSave} />);
    await click(button("提供需求")); await startText();
    await fill(getLabel("第 2 项人天"), "11");
    await click(button("添加一项"));
    await fill(getLabel("第 4 项工作内容"), "额外手动服务");
    api.estimate.mockResolvedValue({ ...estimateResult(), items: [item("new-ai-1", { days: 7 }), item("new-ai-2", { name: "更新的开发范围", roleId: "developer", days: 12 })] });
    await click(button("补充需求"));
    expect(host.textContent).toContain("手动添加的服务会保留");
    await click(button("重新估算并更新明细"));
    await settle(() => expect(getLabel<HTMLInputElement>("第 2 项人天").value).toBe("7"));
    expect(host.querySelectorAll('[aria-label^="报价项 "]')).toHaveLength(4);
    expect(getLabel<HTMLInputElement>("第 1 项工作内容").value).toBe("原有手动服务");
    expect(getLabel<HTMLInputElement>("第 4 项工作内容").value).toBe("额外手动服务");
    await click(button("撤销上一步"));
    expect(getLabel<HTMLInputElement>("第 2 项人天").value).toBe("11");
    await click(button("保存并预览报价单"));
    expect(onSave.mock.calls[0][0].map((entry: BuilderItem) => entry.id)).toEqual(["manual", "ai-1", "ai-2", expect.any(String)]);
  });

  it("价目表不匹配时保留材料而不把另一版估算加入报价", async () => {
    api.estimate.mockResolvedValue({ ...estimateResult(), priceBookId: 8, priceBookHash: "another" });
    await render(<QuoteBuilder />);
    await fill(host.querySelector("textarea")!, "客户需要一个企业知识库。");
    await click(button("估算工作量与报价"));
    await settle(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain("价目表刚刚更新"));
    expect(host.querySelector('[aria-label="可编辑报价明细"]')).toBeNull();
    expect(host.querySelector("textarea")!.value).toContain("企业知识库");
  });

  it("显式继续草稿时恢复材料和人工修改，保存成功后只清除这份草稿", async () => {
    await render(<QuoteBuilder />);
    await upload(new File(["synthetic"], "需求截图.png", { type: "image/png" }));
    await settle(() => expect(host.textContent).toContain("材料已读取"));
    await click(button("估算工作量与报价"));
    await settle(() => expect(host.querySelector('[data-testid="quote-estimate-summary"]')).not.toBeNull());
    await fill(getLabel("第 1 项工作内容"), "人工核对的权限范围");
    await fill(getLabel("第 1 项人天"), "9.5");
    await act(async () => root.unmount());
    const savedDraft = listQuoteDrafts(sessionStorage, 1)[0];
    expect(savedDraft).toBeTruthy();
    api.searchParams = new URLSearchParams(`draft=${savedDraft.draftId}`);
    root = createRoot(host);
    await render(<QuoteBuilder />);
    expect(document.body.textContent).toContain("已继续上次未保存的报价");
    expect(getLabel<HTMLInputElement>("第 1 项工作内容").value).toBe("人工核对的权限范围");
    expect(getLabel<HTMLInputElement>("第 1 项人天").value).toBe("9.5");
    await click(button("补充需求"));
    expect(getLabel<HTMLTextAreaElement>("需求材料原文").value).toContain("企业知识库");
    expect(api.recognize).toHaveBeenCalledTimes(1);
    await click(button("保存并预览报价单"));
    const labels = Array.from(document.querySelectorAll("label"));
    await fill(labels.find(label => label.textContent === "客户名称")!.querySelector("input")!, "恢复测试客户");
    await click(button("确认保存"));
    expect(readQuoteDraft(sessionStorage, 1, savedDraft.draftId)).toBeNull();
    expect(listQuoteDrafts(sessionStorage, 1)).toEqual([]);
    expect(api.create.mock.calls[0][0].config.estimateId).toBe("estimate-fixture-run-1");
    expect(api.create.mock.calls[0][0].requestId).toMatch(/^[a-z0-9-]+$/);
  });

  it("列表点「新建报价」永远从空白开始，旧草稿留在注册表等待显式继续", async () => {
    const oldDraft = {
      version: 2 as const, draftId: "old-draft", savedAt: Date.now(), priceBookHash: "book-hash-7", title: "旧报价", customerName: "旧客户", requestId: "old-request",
      builder: {
        discountPct: 100, generatedItemIds: [], estimate: null,
        items: [{ id: "old-item", kind: "custom" as const, name: "旧明细", note: "", roleId: "developer", taxCategory: "service_6" as const, days: 3, factor: 1, headcount: 0, months: 0, extraCost: 0, discountPct: null, priceOverride: null }],
        requirement: { text: "上一份未保存报价的需求", completed: true, materials: [] },
      },
    };
    expect(writeQuoteDraft(sessionStorage, 1, oldDraft)).toBe(true);
    sessionStorage.setItem("fde:quote-input:v1:1:#/quotes/builder:builder:old-draft:book-hash-7", JSON.stringify({ at: Date.now(), value: oldDraft.builder }));
    writeEstimateJobRef(quoteEstimateJobKey(1, "old-draft"), { requestId: "old-job", content: "上一份未保存报价的需求", priceBookId: 7 });
    api.searchParams = new URLSearchParams();
    await render(<QuoteBuilder />);
    expect(host.querySelector("textarea")?.value ?? "").toBe("");
    expect(host.textContent).not.toContain("已继续上次未保存的报价");
    expect(host.textContent).not.toContain("旧明细");
    expect(readQuoteDraft(sessionStorage, 1, "old-draft")).toEqual(oldDraft);
    expect(sessionStorage.getItem("fde:quote-input:v1:1:#/quotes/builder:builder:old-draft:book-hash-7")).not.toBeNull();
    expect(sessionStorage.getItem(quoteEstimateJobKey(1, "old-draft"))).not.toBeNull();
  });

  it("取消估算会中断请求，迟到结果不覆盖已继续录入的手动明细", async () => {
    let finish!: (value: BuilderEstimateResult) => void;
    api.estimate.mockImplementationOnce(() => new Promise<BuilderEstimateResult>(resolve => { finish = resolve; }));
    await render(<QuoteBuilder />);
    await fill(host.querySelector("textarea")!, "客户需要一个企业知识库");
    await click(button("估算工作量与报价"));
    await settle(() => expect(api.estimate).toHaveBeenCalledTimes(1));
    const signal = api.estimate.mock.calls[0][1].signal as AbortSignal;
    await click(button("取消本次估算"));
    expect(signal.aborted).toBe(true);
    expect(host.textContent).toContain("需求材料和已有明细均已保留");
    await click(button("展开价目表"));
    await click(button("手动添加一项"));
    await fill(getLabel("第 1 项工作内容"), "取消后手动添加");
    await act(async () => finish(estimateResult()));
    expect(getLabel<HTMLInputElement>("第 1 项工作内容").value).toBe("取消后手动添加");
    expect(host.querySelectorAll('[aria-label^="报价项 "]')).toHaveLength(1);
    expect(host.querySelector('[data-testid="quote-estimate-summary"]')).toBeNull();
  });

  it("一次超过二十份材料时明确拒绝且不启动解析", async () => {
    await render(<QuoteBuilder />);
    const input = getLabel<HTMLInputElement>("上传需求材料");
    Object.defineProperty(input, "files", { configurable: true, value: Array.from({ length: 21 }, (_, index) => new File(["x"], `需求${index}.md`)) });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("最多保留 20 份材料");
    expect(api.recognize).not.toHaveBeenCalled();
  });

  it("主报价入口展示实际采用的团队经验与人天调整来源", async () => {
    const result = estimateResult();
    result.memoryReferences = [{ id: 11, quoteId: 42, revisionNo: 0, kind: "feedback", quoteNo: "Q-REFERENCE", customerName: "参考客户", content: "企业微信权限对接需预留联调时间" }];
    result.calibration = { status: "applied", reason: "采用三个同类已确认项目的复盘", profileKey: "custom", version: "calibration-v1", sampleCount: 3, independentQuotes: 3, boost: 1.625, uncalibratedDays: 8, adjustedDays: 13, adjustments: [{ itemId: "ai-1", beforeDays: 3, afterDays: 5 }, { itemId: "ai-2", beforeDays: 5, afterDays: 8 }] };
    api.estimate.mockResolvedValue(result);
    await render(<QuoteBuilder />); await startText();
    // 校准来源与假设/原文依据并入「估算说明」Tab（有内容时才出现）。
    await click(tabButton("估算说明"));
    expect(host.textContent).toContain("已参考 3 个同类项目：8 → 13 人天");
    expect(host.textContent).toContain("已参考 1 条团队经验");
    expect(host.querySelector('a[href="#/quotes/42"]')?.textContent).toContain("Q-REFERENCE");
  });

  it("超限文件在本地拒绝，不触发读取或 AI", async () => {
    await render(<QuoteBuilder />);
    const file = new File(["x"], "大文件.pdf", { type: "application/pdf" });
    Object.defineProperty(file, "size", { value: 7 * 1024 * 1024 });
    await upload(file);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("超过 6 MB");
    expect(api.recognize).not.toHaveBeenCalled(); expect(api.estimate).not.toHaveBeenCalled();
  });

  it("驻场人数与月份、硬件金额保留独立计价；未报价硬件阻止保存", async () => {
    api.estimate.mockResolvedValue({ ...estimateResult(), items: [item("staff", { kind: "outsourcing", name: "驻场支持", days: 0, headcount: 2, months: 1 }), item("hardware", { kind: "hardware", name: "服务器", roleId: "", taxCategory: "hardware_13", days: 0, extraCost: 0 })] });
    const onSave = vi.fn();
    await render(<BuilderPanel roles={roles} priceBookId={7} priceBookHash="book-hash-7" onSendToQuote={onSave} />); await startText();
    expect(button("保存并预览报价单").disabled).toBe(true);
    await fill(getLabel("第 2 项采购金额"), "10000");
    await fill(getLabel("第 1 项驻场月数"), "2");
    expect(button("保存并预览报价单").disabled).toBe(false);
    await click(button("保存并预览报价单"));
    const [items, discount] = onSave.mock.calls[0];
    expect(items[0]).toMatchObject({ kind: "outsourcing", headcount: 2, months: 2 });
    expect(items[1]).toMatchObject({ kind: "hardware", taxCategory: "hardware_13", days: 0, extraCost: 10000 });
    const summary = computeBuilderQuote(items, roles, discount, DEFAULT_TAX_CONFIG);
    expect(computeQuote(builderItemsToProjectConfig(items, discount), rules, 3).totals.totalCents).toBe(summary.totals.totalCents);
  });
});
