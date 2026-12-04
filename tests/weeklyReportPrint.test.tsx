// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const LONG_TEXT = `长文本段落：${"本周客户沟通与项目推进细节。".repeat(400)}`;
const TAIL_SENTINEL = "尾部哨兵-END-OF-REPORT";

const content = {
  workSummary: {
    customerVisits: [LONG_TEXT, `最后一条：${TAIL_SENTINEL}`],
    communications: ["完成客户需求澄清"],
    projectAdvancement: ["POC 环境部署完成"],
    opportunityTracking: ["新机会跟进中"],
  },
  projectDetails: [
    {
      customerName: "演示制造企业",
      currentPhase: "POC",
      progress: LONG_TEXT,
      milestones: "本周完成联调",
      blockers: "接口联调排期",
      resolution: "已协调资源",
    },
  ],
  opportunityResults: {
    newCustomers: ["新增客户 A"],
    newTalkTracks: ["新增话术 A"],
    sedimentedExperience: ["沉淀经验 A"],
    potentialOpportunities: ["潜在机会 A"],
  },
  risksAndIssues: {
    businessIssues: ["商务风险 A"],
    projectRisks: ["项目风险 A"],
    pendingCoordination: ["待协调 A"],
  },
  nextWeekPlan: {
    goals: ["目标 A"],
    keyActions: ["关键动作 A"],
    focusAreas: ["重点领域 A"],
  },
};

const report = {
  id: 1,
  weekStart: "2026-11-16",
  title: "团队周报",
  content,
  rawContent: content,
  aggregatedData: {},
  createdAt: "2026-11-20T10:00:00.000Z",
};

vi.mock("../src/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 1 } }) }));
vi.mock("../src/lib/weeklyReportAi", () => ({
  generateWeeklyReport: vi.fn(),
  regenerateSection: vi.fn(),
}));
vi.mock("../src/lib/senseaudio", () => ({ isCancelledError: () => false }));
vi.mock("../src/providers/trpc", () => {
  const noopMutation = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false });
  return {
    trpc: {
      useUtils: () => ({ weeklyReport: { getByWeek: { invalidate: vi.fn() } } }),
      weeklyReport: {
        getByWeek: { useQuery: () => ({ data: report, isLoading: false }) },
        aggregateData: {
          useQuery: () => ({
            data: {
              totalCustomers: 1,
              totalStaff: 2,
              customers: [{ id: 1, name: "演示制造企业", risks: [{ level: "high" }] }],
              newTalkTracks: [{ scene: "首访", script: "话术", type: "value_guidance", customerName: "演示制造企业" }],
              newVisitCount: 1,
              progressCount: 1,
            },
            isLoading: false,
          }),
        },
        save: { useMutation: noopMutation },
        update: { useMutation: noopMutation },
        updateSection: { useMutation: noopMutation },
      },
    },
  };
});

import WeeklyReport from "../src/pages/WeeklyReport";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

async function render() {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <WeeklyReport />
      </MemoryRouter>,
    );
  });
}

function reportGroup(): HTMLElement {
  const group = host.querySelector<HTMLElement>(".report-group");
  expect(group).toBeTruthy();
  return group!;
}

function clickGroupHeader() {
  const header = reportGroup().querySelector<HTMLButtonElement>(".report-group-header");
  expect(header).toBeTruthy();
  return header!;
}

function sectionCollapseButton(title: string): HTMLButtonElement {
  const titleSpan = Array.from(host.querySelectorAll("span")).find(span => span.textContent === title);
  expect(titleSpan).toBeTruthy();
  const header = titleSpan!.parentElement!;
  const buttons = Array.from(header.querySelectorAll("button"));
  expect(buttons.length).toBeGreaterThan(0);
  return buttons[buttons.length - 1];
}

describe("周报打印不截断（#59）", () => {
  it("折叠分组时内容仍在 DOM，并标记为打印可见", async () => {
    await render();
    expect(host.textContent).toContain(TAIL_SENTINEL);

    const header = clickGroupHeader();
    await act(async () => header.click());

    const group = reportGroup();
    const contentDiv = group.querySelector<HTMLElement>("div.hidden");
    expect(contentDiv).toBeTruthy();
    expect(contentDiv!.className).toContain("print:block");
    expect(host.textContent).toContain(TAIL_SENTINEL);
    expect(group.className).toContain("print:overflow-visible");
  });

  it("折叠小节时内容仍在 DOM，打印时强制显示", async () => {
    await render();
    const collapse = sectionCollapseButton("客户拜访");
    await act(async () => collapse.click());
    expect(host.textContent).toContain(TAIL_SENTINEL);

    const hiddenText = Array.from(host.querySelectorAll<HTMLElement>("div.hidden")).find(
      element => element.textContent?.includes(TAIL_SENTINEL),
    );
    expect(hiddenText).toBeTruthy();
    expect(hiddenText!.className).toContain("print:block");
  });

  it("打印样式允许跨页分割并设置 A4 页边距，不再强制 avoid", async () => {
    await render();
    const style = host.querySelector("style");
    expect(style).toBeTruthy();
    const css = style!.textContent ?? "";

    expect(css).toContain("break-inside: auto");
    expect(css).not.toContain("break-inside: avoid");
    expect(css).not.toContain("page-break-inside: avoid");
    expect(css).toContain("overflow: visible");
    expect(css).toContain("@page");
    expect(css).toContain("A4");
    expect(css).toContain("margin");
  });
});
