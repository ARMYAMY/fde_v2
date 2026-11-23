// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultPriceBookRules } from "../contracts/quote";

const api = vi.hoisted(() => ({
  navigate: vi.fn(), saveBook: vi.fn(), activateBook: vi.fn(), invalidate: vi.fn(), refetch: vi.fn(),
  isAdmin: true,
  listItems: [] as unknown[],
  listTotal: 0,
  listTotalPages: 1,
  deletedTotal: 0,
  deleteCalls: [] as number[],
  restoreCalls: [] as number[],
  deleteError: null as null | Error,
  catalogs: [] as unknown[],
  saveState: { isPending: false },
  query: new URLSearchParams(),
  summary: null as null | { totalCount: number; draftCount: number; pendingApprovalCount: number; redlineCount: number; totalAmountCents: number; averageMarginPercent: number | null },
  estimateStatuses: [] as Array<{ requestId: string; status: string; error: string | null; stage: string | null; updatedAt: number }>,
  estimateStatusCalls: [] as string[][],
  cancelCalls: [] as string[],
}));
vi.mock("react-router", () => ({
  useNavigate: () => api.navigate,
  useSearchParams: () => [api.query, (next: URLSearchParams | ((previous: URLSearchParams) => URLSearchParams)) => {
    api.query = typeof next === "function" ? next(api.query) : next;
  }],
  Link: ({ to, children, ...props }: { to: string; children: ReactNode }) => <a href={to} {...props}>{children}</a>,
}));
vi.mock("../src/hooks/useAuth", () => ({ useAuth: () => ({ isAdmin: api.isAdmin, user: { id: 1, role: "admin", username: "tester" } }) }));
vi.mock("../src/providers/trpc", () => ({
  trpc: {
    useUtils: () => ({ quote: { preview: { invalidate: api.invalidate }, list: { invalidate: api.invalidate }, deletedCount: { invalidate: api.invalidate } } }),
    quote: {
      catalogs: {
        list: { useQuery: () => ({ data: api.catalogs, isLoading: false, error: null, refetch: api.refetch }) },
        save: { useMutation: () => ({
          isPending: api.saveState.isPending,
          mutateAsync: async (input: unknown) => { api.saveBook(input); return { id: 9 }; },
        }) },
        activate: { useMutation: () => ({ isPending: false, mutateAsync: async (input: unknown) => { api.activateBook(input); return { success: true }; } }) },
      },
      list: { useQuery: () => ({ data: { items: api.listItems, page: 1, pageSize: 20, total: api.listTotal, totalPages: api.listTotalPages, summary: api.summary }, isLoading: false, error: null, isFetching: false, isPlaceholderData: false, refetch: api.refetch }) },
      deletedCount: { useQuery: () => ({ data: api.deletedTotal, refetch: api.refetch }) },
      delete: { useMutation: () => ({ isPending: false, mutateAsync: async (input: { quoteId: number }) => {
        if (api.deleteError) throw api.deleteError;
        api.deleteCalls.push(input.quoteId);
        return { quoteId: input.quoteId, quoteNo: "SZKT-TEST", status: "draft", deletedAt: new Date() };
      } }) },
      restore: { useMutation: () => ({ isPending: false, mutateAsync: async (input: { quoteId: number }) => {
        api.restoreCalls.push(input.quoteId);
        return { quoteId: input.quoteId, quoteNo: "SZKT-TEST", status: "draft" };
      } }) },
      companyProfile: {
        get: { useQuery: () => ({ data: { fullName: "北京神州鲲泰信息技术有限公司 · FDE 技术交付中心", website: "", defaultOwnerPhone: "", defaultOwnerEmail: "" }, isLoading: false, error: null }) },
      },
      get: { useQuery: () => ({ data: undefined, isLoading: false, error: null }) },
      estimateJobs: {
        statuses: {
          useQuery: (input: { requestIds: string[] }) => {
            api.estimateStatusCalls.push(input.requestIds);
            return { data: api.estimateStatuses.filter(row => input.requestIds.includes(row.requestId)), isLoading: false, error: null };
          },
        },
        cancel: { useMutation: () => ({ isPending: false, mutateAsync: async (input: { requestId: string }) => { api.cancelCalls.push(input.requestId); return { status: "cancelled" }; } }) },
      },
      approvalSettings: { useQuery: () => ({ data: { amountCents: null, approverId: null, version: 0, approvers: [] } }) },
      updateApprovalSettings: { useMutation: () => ({ isPending: false, reset: vi.fn(), mutate: vi.fn() }) },
    },
  },
}));

import QuoteList from "../src/pages/QuoteList";
import { listQuoteDrafts, writeQuoteDraft, type QuoteLocalDraft } from "../src/lib/quoteDraft";
import { AppProviders } from "./support/AppProviders";

const rules = defaultPriceBookRules();
rules.laborRoles = [
  { key: "solution_architect", name: "解决方案架构师", dailyRate: 2000, costDailyRate: 1000 },
  { key: "developer", name: "开发工程师", dailyRate: 1200, costDailyRate: 500 },
];
let host: HTMLDivElement;
let root: Root;

async function render() { await act(async () => { root.render(<AppProviders><QuoteList /></AppProviders>); }); }
function button(text: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll("button")).find(candidate => candidate.textContent?.trim().startsWith(text));
  if (!found) throw new Error(`Missing button: ${text}`);
  return found;
}
async function click(element: Element) { await act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); }

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  api.isAdmin = true;
  api.listItems = [];
  api.listTotal = 0;
  api.listTotalPages = 1;
  api.summary = null;
  api.deletedTotal = 0;
  api.deleteCalls = [];
  api.restoreCalls = [];
  api.deleteError = null;
  api.query = new URLSearchParams();
  api.estimateStatuses = [];
  api.estimateStatusCalls = [];
  api.cancelCalls = [];
  api.catalogs = [{ id: 3, name: "FDE 标准价目表", version: 3, status: "active", contentHash: "hash-3", activatedAt: new Date(), rulesJson: rules }];
  api.saveState.isPending = false;
  api.refetch.mockResolvedValue(undefined);
  api.invalidate.mockResolvedValue(undefined);
  api.activateBook.mockResolvedValue(undefined);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; });

describe("报价列表分页：默认每页 20 条，可切换、上一页/下一页/页码与总数同步", () => {
  function row(id: number) {
    return { id, quoteNo: `SZKT-20261116-${String(id).padStart(4, "0")}`, title: `报价 ${id}`, customerName: "客户", status: "draft", currentRevisionNo: 0, totalCents: 1000, mode: "product", ownerUserId: 1, ownerName: "负责人", ownerUsername: "owner", createdAt: new Date(), updatedAt: new Date() };
  }

  it("显示共 N 条与页码，翻页写入 URL query，首页/末页边界禁用", async () => {
    api.listItems = Array.from({ length: 20 }, (_, index) => row(index + 1));
    api.listTotal = 45;
    api.listTotalPages = 3;
    api.query = new URLSearchParams("page=2&pageSize=20");
    await render();
    expect(host.textContent).toContain("共 45 条");
    expect(host.textContent).toContain("20 条 / 页");
    // 末页页码出现在省略号列表里。
    expect(host.textContent).toContain("3");
    await click(button("下一页"));
    expect(api.query.get("page")).toBe("3");
    await click(button("上一页"));
    // 从第 2 页回退到第 1 页时 page 参数被移除（等价第 1 页）。
    expect([null, "1"]).toContain(api.query.get("page"));
    // 空数据第 1 页时上一页/下一页均禁用。
    api.listItems = []; api.listTotal = 0; api.listTotalPages = 1;
    api.query = new URLSearchParams();
    await render();
    expect(Array.from(document.querySelectorAll<HTMLButtonElement>("nav[aria-label='报价分页'] button[aria-label='上一页']")).every(el => el.disabled)).toBe(true);
    expect(Array.from(document.querySelectorAll<HTMLButtonElement>("nav[aria-label='报价分页'] button[aria-label='下一页']")).every(el => el.disabled)).toBe(true);
  });

  it("切换每页条数会写入 pageSize 并重置到第 1 页", async () => {
    api.listItems = Array.from({ length: 10 }, (_, index) => row(index + 1));
    api.listTotal = 100; api.listTotalPages = 10;
    api.query = new URLSearchParams("page=5");
    await render();
    const select = host.querySelector('[aria-label="每页条数"]') as HTMLSelectElement;
    select.value = "50";
    await act(async () => { select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(api.query.get("pageSize")).toBe("50");
    expect(api.query.get("page")).toBeNull();
  });
});

describe("报价列表只负责查找，不再保留旧的产品/项目向导", () => {
  it("没有旧类型选择、席位或模板入口，空态直接引导 AI 估算", async () => {
    await render();
    expect(host.textContent).toContain("上传客户需求");
    expect(host.textContent).not.toMatch(/产品报价|项目 \/ 人力报价|版本 \/ 席位|按模板新建|三合一工作台/);
    expect(host.querySelector('[aria-label="按报价类型筛选"]')).toBeNull();
    await click(button("新建第一份报价"));
    expect(api.navigate).toHaveBeenCalledWith("/quotes/builder");
  });

  it("价目表入口进入独立页面，不再挤在报价列表内", async () => {
    await render();
    await click(button("价目表"));
    expect(api.navigate).toHaveBeenCalledWith("/quotes/price-book");
    expect(host.querySelector('[aria-label="第 1 个角色对外单价"]')).toBeNull();
  });
});

describe("报价列表首页 UI 规范（工具栏/搜索栏/统计条/模板卡）", () => {
  it("两个次级入口共用同一次级按钮样式，价目表按钮内带大类徽标且旧价目表胶囊已移除", async () => {
    await render();
    const secondary = ["使用指引", "价目表"].map(text => button(text));
    const classes = secondary.map(node => node.className);
    expect(new Set(classes).size).toBe(1);
    expect(classes[0]).toContain("h-9");
    expect(classes[0]).toContain("rounded-lg");
    expect(classes[0]).toContain("border-zinc-200");
    expect(secondary[1].textContent).toContain("大类");
    // Agent 接入已迁入 AI 中台「设置」Tab，报价页不再保留入口。
    expect(host.textContent).not.toContain("Agent 接入");
    // 搜索栏右侧旧胶囊已删除。
    expect(host.textContent).not.toContain("FDE 标准价目表 · v");
  });

  it("统计条按真实 summary 渲染，空数据时显示 0 / ¥0.00", async () => {
    api.summary = null;
    await render();
    const stats = host.querySelector('[aria-label="报价总览"]');
    expect(stats?.textContent).toContain("¥0.00");
    api.summary = { totalCount: 4, draftCount: 2, pendingApprovalCount: 1, redlineCount: 1, totalAmountCents: 123456, averageMarginPercent: 41.5 };
    await render();
    const filled = host.querySelector('[aria-label="报价总览"]')?.textContent ?? "";
    expect(filled).toContain("¥1,234.56");
    expect(filled).toContain("41.5%");
    expect(filled).toContain("触发红线待审批");
  });

  it("模板卡点击后新建独立草稿并跳转工作台（不是静态卡片）", async () => {
    await render();
    const cards = Array.from(document.querySelectorAll("button")).filter(node => node.textContent?.includes("套用 →"));
    expect(cards).toHaveLength(3);
    await click(cards[0]);
    const drafts = listQuoteDrafts(sessionStorage, 1);
    expect(drafts).toHaveLength(1);
    expect(drafts[0].builder.items.length).toBeGreaterThanOrEqual(3);
    expect(drafts[0].builder.items[0].roleId).toBeTruthy();
    expect(drafts[0].priceBookHash).toBe("hash-3");
    expect(api.navigate).toHaveBeenCalledWith(expect.stringContaining("/quotes/builder?draft="));
    expect(api.navigate).toHaveBeenCalledWith(expect.stringContaining("from=template"));
  });
});

describe("报价软删除：行内删除入口、二次确认与回收站恢复", () => {
  function row(id: number, status: string) {
    return { id, quoteNo: `SZKT-20261117-${String(id).padStart(4, "0")}`, title: `报价 ${id}`, customerName: "客户", status, currentRevisionNo: 0, totalCents: 1000, mode: "product", ownerUserId: 1, ownerName: "负责人", ownerUsername: "owner", createdAt: new Date(), updatedAt: new Date() };
  }

  it("草稿行有删除入口，待审批行没有；点击后弹含报价名称的二次确认并说明可恢复", async () => {
    api.listItems = [row(1, "draft"), row(2, "pending_approval")];
    api.listTotal = 2;
    await render();
    // 移动端卡片与桌面表格各渲染一份入口；只有草稿行有「删除」，待审批行没有。
    const deleteButtons = Array.from(document.querySelectorAll("button")).filter(candidate => candidate.textContent?.trim() === "删除");
    expect(deleteButtons).toHaveLength(2);
    await click(deleteButtons[0]);
    expect(document.body.textContent).toContain("删除这份报价？");
    expect(document.body.textContent).toContain("报价 1");
    expect(document.body.textContent).toContain("「已删除」里恢复");
  });

  it("确认删除后调用接口并刷新列表与「已删除」徽标，统计条不再把该报价算进去", async () => {
    api.listItems = [row(1, "draft")];
    api.listTotal = 1;
    await render();
    await click(button("删除"));
    const confirm = Array.from(document.querySelectorAll("button")).find(candidate => candidate.textContent?.trim() === "确认删除");
    if (!confirm) throw new Error("missing confirm button");
    await click(confirm);
    expect(api.deleteCalls).toEqual([1]);
    // 列表与「已删除」徽标一起失效，切回其它筛选时不会读到旧缓存。
    expect(api.invalidate).toHaveBeenCalled();
    // 删除成功后列表数据由后端刷新：这里模拟后端返回空列表，统计条与回收站徽标同步。
    api.listItems = []; api.listTotal = 0; api.deletedTotal = 1;
    await render();
    expect(host.textContent).toContain("已删除（1）");
    expect(host.textContent).toContain("还没有报价");
  });

  it("服务端拒绝删除时展示中文错误，不静默失败", async () => {
    api.listItems = [row(1, "draft")];
    api.listTotal = 1;
    api.deleteError = new Error("当前状态为「待审批」，只有草稿（测算中）报价可以删除；已提交审批或已生效的报价请使用归档");
    await render();
    await click(button("删除"));
    const confirm = Array.from(document.querySelectorAll("button")).find(candidate => candidate.textContent?.trim() === "确认删除");
    if (!confirm) throw new Error("missing confirm button");
    await click(confirm);
    expect(document.querySelector("[role='alert']")?.textContent).toContain("只有草稿（测算中）报价可以删除");
    expect(api.deleteCalls).toEqual([]);
  });

  it("状态筛选含「已删除」入口并显示数量徽标，已删除行只给恢复操作", async () => {
    api.listItems = [row(7, "draft")];
    api.listTotal = 1;
    api.deletedTotal = 2;
    api.query = new URLSearchParams("status=deleted");
    await render();
    const select = host.querySelector('[aria-label="按报价状态筛选"]') as HTMLSelectElement;
    expect(Array.from(select.options).map(option => option.value)).toContain("deleted");
    expect(Array.from(select.options).map(option => option.textContent)).toContain("已删除（2）");
    expect(select.value).toBe("deleted");
    expect(document.body.textContent).toContain("已删除");
    await click(button("恢复"));
    expect(api.restoreCalls).toEqual([7]);
    expect(api.invalidate).toHaveBeenCalled();
  });
});

describe("进行中的报价：未保存草稿与 AI 估算状态", () => {
  function localDraft(patch: Partial<QuoteLocalDraft> = {}): QuoteLocalDraft {
    return {
      version: 2, draftId: "draft-running", savedAt: Date.now(), priceBookHash: "hash-3", title: "券商知识库报价", customerName: "测试券商", requestId: "request-1",
      builder: {
        discountPct: 100, generatedItemIds: [], estimate: null, items: [],
        requirement: { text: "客户需要知识库", completed: false, materials: [], estimateJob: { requestId: "job-1", content: "客户需要知识库", priceBookId: 3 } },
      },
      ...patch,
    };
  }

  it("AI 估算进行中时显示「AI 生成报价中」，点查看进度回到同一份草稿", async () => {
    writeQuoteDraft(sessionStorage, 1, localDraft());
    api.estimateStatuses = [{ requestId: "job-1", status: "running", error: null, stage: null, updatedAt: Date.now() }];
    await render();
    expect(host.textContent).toContain("进行中的报价");
    expect(host.textContent).toContain("AI 生成报价中");
    expect(host.textContent).toContain("券商知识库报价");
    expect(api.estimateStatusCalls).toContainEqual(["job-1"]);
    await click(button("查看进度"));
    expect(api.navigate).toHaveBeenCalledWith("/quotes/builder?draft=draft-running");
  });

  it("估算完成后提示待保存，没有后台任务时显示未保存草稿", async () => {
    writeQuoteDraft(sessionStorage, 1, localDraft());
    api.estimateStatuses = [{ requestId: "job-1", status: "succeeded", error: null, stage: null, updatedAt: Date.now() }];
    await render();
    expect(host.textContent).toContain("估算完成 · 待保存");
    await click(button("继续处理"));
    expect(api.navigate).toHaveBeenCalledWith("/quotes/builder?draft=draft-running");

    await act(async () => root.unmount());
    host.innerHTML = "";
    sessionStorage.clear();
    writeQuoteDraft(sessionStorage, 1, localDraft({ draftId: "draft-manual", title: "手动整理的报价", builder: { ...localDraft().builder, requirement: { text: "手动需求", completed: false, materials: [] } } }));
    api.estimateStatuses = [];
    root = createRoot(host);
    await render();
    expect(host.textContent).toContain("未保存草稿");
    expect(host.textContent).toContain("手动整理的报价");
  });

  it("丢弃未保存报价会先取消后台任务，再移除本地草稿", async () => {
    writeQuoteDraft(sessionStorage, 1, localDraft());
    api.estimateStatuses = [{ requestId: "job-1", status: "running", error: null, stage: null, updatedAt: Date.now() }];
    await render();
    await click(button("查看进度"));
    const discard = document.querySelector('[aria-label="丢弃 券商知识库报价"]') as HTMLButtonElement;
    expect(discard).toBeTruthy();
    await click(discard);
    expect(document.body.textContent).toContain("丢弃这份未保存的报价");
    await click(button("丢弃报价"));
    await act(async () => { await Promise.resolve(); });
    expect(api.cancelCalls).toEqual(["job-1"]);
    expect(listQuoteDrafts(sessionStorage, 1)).toEqual([]);
    expect(host.textContent).not.toContain("券商知识库报价");
  });
});
