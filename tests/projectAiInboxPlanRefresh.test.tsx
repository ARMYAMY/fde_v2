// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => {
  const plan = {
    phases: [] as Array<{ id: number; code: string; title: string }>,
    listeners: new Set<() => void>(),
    version: 0,
  };
  const updatedPhase = { id: 41, code: "PHASE-001", title: "需求调研" };
  return {
    plan,
    items: [] as Array<Record<string, unknown>>,
    invalidateQueue: vi.fn(async () => undefined),
    invalidateAiInbox: vi.fn(async () => undefined),
    invalidateOverview: vi.fn(async () => undefined),
    invalidatePlan: vi.fn(async () => {
      plan.phases = [updatedPhase];
      plan.version += 1;
      for (const listener of plan.listeners) listener();
    }),
    invalidateMyTasks: vi.fn(async () => undefined),
    accept: vi.fn(async () => ({ entityId: 12 })),
    reject: vi.fn(async () => ({})),
    batchAccept: vi.fn(async () => ({})),
    commitReview: vi.fn(async () => ({ results: [] })),
    previewReview: vi.fn(async () => ({ selectedCount: 0, willWrite: [], warnings: [] })),
    onChanged: vi.fn(async () => undefined),
  };
});

vi.mock("react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../src/providers/trpc", async () => {
  const React = await import("react");
  const mutation = (mutateAsync: (...args: unknown[]) => Promise<unknown>) => ({
    mutateAsync,
    variables: undefined,
    error: null,
    isPending: false,
  });
  const usePlanQuery = () => {
    React.useSyncExternalStore(
      listener => {
        api.plan.listeners.add(listener);
        return () => api.plan.listeners.delete(listener);
      },
      () => api.plan.version
    );
    return {
      data: { phases: api.plan.phases, unassignedTasks: [] },
      isLoading: false,
      error: null,
    };
  };
  return {
    trpc: {
      useUtils: () => ({
        projectMemory: {
          aiReviewQueue: { invalidate: api.invalidateQueue },
          aiInbox: { invalidate: api.invalidateAiInbox },
        },
        project: { getOverview: { invalidate: api.invalidateOverview } },
        projectPlan: {
          list: { invalidate: api.invalidatePlan },
          myTasks: { invalidate: api.invalidateMyTasks },
        },
      }),
      projectPlan: { list: { useQuery: usePlanQuery } },
      projectMemory: {
        aiReviewQueue: {
          useInfiniteQuery: () => ({
            data: {
              pages: [
                {
                  items: api.items,
                  counts: {
                    project_profile: 0,
                    requirement: 0,
                    decision: 0,
                    plan_phase: 1,
                    action_item: 1,
                    progress_update: 0,
                    risk: 0,
                    stakeholder: 0,
                    delivery_draft: 0,
                  },
                  total: 2,
                  latestRunId: 1,
                  runs: [
                    {
                      id: 1,
                      createdAt: new Date("2026-11-20T02:00:00Z"),
                      sources: [{ title: "项目计划.xlsx" }],
                      status: "done",
                      processedCount: 0,
                      pendingCount: 2,
                      baseMemoryRevision: 0,
                    },
                  ],
                  latestPending: 2,
                  historicalPending: 0,
                  processedTotal: 0,
                  nextCursor: undefined,
                },
              ],
            },
            isLoading: false,
            error: null,
            refetch: vi.fn(),
            hasNextPage: false,
            isFetchingNextPage: false,
            fetchNextPage: vi.fn(),
          }),
        },
        aiCandidateEvidence: {
          useQuery: () => ({ data: null, isLoading: false }),
        },
        acceptAiCandidate: { useMutation: () => mutation(api.accept) },
        batchAcceptAiCandidates: { useMutation: () => mutation(api.batchAccept) },
        commitAiReviewBatch: { useMutation: () => mutation(api.commitReview) },
        previewAiReviewBatch: { useMutation: () => mutation(api.previewReview) },
        rejectAiCandidate: { useMutation: () => mutation(api.reject) },
        listProgressUpdates: { invalidate: api.invalidateOverview },
        progressTimeline: { invalidate: api.invalidateOverview },
        timeline: { invalidate: api.invalidateOverview },
      },
    },
  };
});

const baseItem = {
  projectId: 7,
  aiRunId: 1,
  sourceDocumentId: 1,
  version: 0,
  status: "pending",
  operationType: "create",
  targetEntityType: null,
  targetEntityId: null,
  duplicateOfId: null,
  duplicateOfType: null,
  reviewerName: null,
  reviewedAt: null,
  acceptedEntityId: null,
  sourceTitle: "项目计划.xlsx",
  currentValue: null,
};
api.items = [
    {
      ...baseItem,
      id: 31,
      candidateType: "plan_phase",
      candidateKey: "phase-a",
      payloadJson: {
        type: "plan_phase",
        title: "需求调研",
        description: "调研业务现状",
        expectedOutcome: "形成调研结论",
        plannedStartDate: null,
        plannedEndDate: null,
      },
    },
    {
      ...baseItem,
      id: 32,
      candidateType: "action_item",
      candidateKey: "task-a",
      payloadJson: {
        type: "action_item",
        title: "访谈业务部门",
        description: null,
        priority: "high",
        dueDate: null,
        suggestedOwnerName: null,
        phaseCandidateKey: "phase-a",
        requirementCandidateKeys: [],
      },
    },
];

import { ProjectAiInbox } from "../src/components/project/ProjectAiInbox";

let root: Root, host: HTMLDivElement;
async function render(node: ReactNode) {
  await act(async () => root.render(node));
}
async function clickInCard(candidateId: number, label: string) {
  const card = host.querySelector(`[data-candidate-id="${candidateId}"]`);
  const button = Array.from(card?.querySelectorAll("button") ?? []).find(item =>
    item.textContent?.includes(label)
  );
  if (!button) throw new Error(`未找到“${label}”按钮`);
  await act(async () => {
    button.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  api.plan.phases = [];
  api.plan.version = 0;
  api.plan.listeners.clear();
  api.invalidatePlan.mockClear();
  api.invalidateMyTasks.mockClear();
  api.accept.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("AI 整理确认阶段后项目计划实时刷新", () => {
  it("confirms a plan_phase candidate and invalidates the shared plan list", async () => {
    await render(
      <ProjectAiInbox
        projectId={7}
        memoryRevision={0}
        organizerEnabled
        ownerLabel="项目负责人"
        canManage
        members={[]}
        onUpload={vi.fn()}
        onChanged={api.onChanged}
      />
    );
    const actionCard = host.querySelector('[data-candidate-id="32"]');
    expect(actionCard).not.toBeNull();
    expect(
      Array.from(actionCard!.querySelectorAll("select")[0].options).map(
        option => option.text
      )
    ).toEqual(["选择任务所属项目阶段（必选）"]);

    await clickInCard(31, "确认并写入项目计划");
    await vi.waitFor(() => {
      expect(api.invalidatePlan).toHaveBeenCalledWith({ projectId: 7 });
      expect(api.invalidateMyTasks).toHaveBeenCalled();
    });

    const options = Array.from(
      host
        .querySelector('[data-candidate-id="32"]')!
        .querySelectorAll("select")[0].options
    ).map(option => option.text);
    expect(options).toContain("PHASE-001 · 需求调研");
  });
});
