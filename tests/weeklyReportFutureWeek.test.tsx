// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  aggregate: {
    weekStart: "2026-02-23",
    customers: [],
    newTalkTracks: [],
    totalCustomers: 1,
    totalStaff: 0,
    newVisitCount: 0,
    progressCount: 0,
    selectionMode: "scoped" as const,
  },
  getByWeek: null as unknown,
  save: vi.fn(),
  update: vi.fn(),
  updateSection: vi.fn(),
  invalidate: vi.fn(),
  queryCalls: [] as Array<{ procedure: string; weekStart: unknown; enabled?: boolean }>,
}));

vi.mock("../src/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 1 } }) }));
vi.mock("../src/providers/trpc", () => ({
  trpc: {
    useUtils: () => ({ weeklyReport: { getByWeek: { invalidate: api.invalidate } } }),
    weeklyReport: {
      getByWeek: {
        useQuery: (input: { weekStart: string }, options?: { enabled?: boolean }) => {
          api.queryCalls.push({ procedure: "getByWeek", weekStart: input.weekStart, enabled: options?.enabled });
          return { data: options?.enabled === false ? null : api.getByWeek, isLoading: false, error: null };
        },
      },
      aggregateData: {
        useQuery: (input: { weekStart: string }, options?: { enabled?: boolean }) => {
          api.queryCalls.push({ procedure: "aggregateData", weekStart: input.weekStart, enabled: options?.enabled });
          return { data: options?.enabled === false ? undefined : api.aggregate, isLoading: false, error: null };
        },
      },
      save: { useMutation: () => ({ isPending: false, mutateAsync: api.save }) },
      update: { useMutation: () => ({ isPending: false, mutateAsync: api.update }) },
      updateSection: { useMutation: () => ({ isPending: false, mutateAsync: api.updateSection }) },
    },
  },
}));

import WeeklyReport from "../src/pages/WeeklyReport";

let host: HTMLDivElement;
let root: Root;

async function render(node: ReactNode) {
  await act(async () => {
    root.render(node);
  });
}

function button(text: string | RegExp): HTMLButtonElement {
  const found = Array.from(host.querySelectorAll("button")).find(candidate => {
    const content = candidate.textContent?.trim() ?? "";
    return typeof text === "string" ? content === text : text.test(content);
  });
  if (!found) throw new Error(`Missing button: ${text}`);
  return found;
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function generateButton(): HTMLButtonElement {
  return button(/AI 生成本周周报/);
}

beforeEach(() => {
  vi.clearAllMocks();
  api.getByWeek = null;
  api.aggregate = {
    weekStart: "2026-02-23",
    customers: [],
    newTalkTracks: [],
    totalCustomers: 1,
    totalStaff: 0,
    newVisitCount: 0,
    progressCount: 0,
    selectionMode: "scoped",
  };
  api.queryCalls = [];
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  // 北京 2026-03-01（周日）12:00，当前周起始日为 2026-02-23。
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-03-01T04:00:00.000Z"));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("周报生成的时间范围", () => {
  it("当前周可生成；切到未来周后按钮禁用并提示原因，回到本周后恢复", async () => {
    await render(<WeeklyReport />);

    expect(generateButton().disabled).toBe(false);
    expect(api.queryCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ procedure: "aggregateData", weekStart: "2026-02-23", enabled: true }),
      ]),
    );
    expect(host.textContent).not.toContain("该周期尚未开始，暂不可生成");

    await click(button("下周"));

    expect(host.textContent).toContain("未来周");
    expect(host.textContent).toContain("该周期尚未开始，暂不可生成");
    expect(host.textContent).toContain("周报仅支持生成当前周与历史周");
    expect(generateButton().disabled).toBe(true);
    expect(generateButton().title).toBe("该周期尚未开始，暂不可生成");
    expect(api.queryCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ procedure: "aggregateData", weekStart: "2026-03-02", enabled: false }),
      ]),
    );

    await click(button("回到本周"));

    expect(host.textContent).not.toContain("该周期尚未开始，暂不可生成");
    expect(generateButton().disabled).toBe(false);
    expect(api.save).not.toHaveBeenCalled();
  });

  it("历史周仍显示可生成按钮", async () => {
    await render(<WeeklyReport />);
    await click(button("上周"));

    expect(generateButton().disabled).toBe(false);
    expect(host.textContent).not.toContain("该周期尚未开始，暂不可生成");
    expect(api.queryCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ procedure: "aggregateData", weekStart: "2026-02-16", enabled: true }),
      ]),
    );
  });
});
