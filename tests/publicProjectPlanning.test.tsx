// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sample from "../src/components/project/fusion/demo/sample-project.json";

vi.mock("../src/providers/trpc", () => ({ trpc: {} }));
vi.mock("../src/hooks/useAuth", () => ({ useAuth: vi.fn() }));
vi.mock("../src/components/common/AppNotifications", () => ({ useNotify: vi.fn() }));
vi.mock("../src/components/project/fusion/demo/enabled", () => ({
  browserSampleEnabled: true,
  browserProjectId: 1210001,
  isBrowserProject: (projectId: number) => projectId === 1210001,
}));

import { readBrowserData } from "../src/components/project/fusion/demo/data";
import { readProjectLocal } from "../src/components/project/fusion/localState";
import {
  dayValue, taskRange, emptyPlanning, projectSchedule, stages, type Model, type PlanningLocal,
} from "../src/components/project/fusion/PlanModel";
import { RequirementGantt } from "../src/components/project/fusion/RequirementGantt";

function initializeSample() {
  const data = readBrowserData(90001, sample);
  const local = readProjectLocal<PlanningLocal>(90001, 1210001, "planning", emptyPlanning);
  return { data, local, schedule: projectSchedule(data.requirements, data.plan, local) };
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
});

describe("public project sample through planning consumers", () => {
  it("initializes valid stage, ordering and member color settings on first open", () => {
    const { data, local } = initializeSample();
    expect(data.requirements).toHaveLength(26);
    expect(Object.keys(local.stages).map(Number).sort((a, b) => a - b))
      .toEqual(data.requirements.map(row => row.id).sort((a, b) => a - b));
    expect(Object.values(local.stages).every(stage => stages.includes(stage))).toBe(true);
    expect(["asc", "desc"]).toContain(local.order);
    expect(Object.values(local.memberColors ?? {})).toHaveLength(3);
    for (const color of Object.values(local.memberColors ?? {})) {
      expect(["blue", "rose", "teal", "violet", "amber"]).toContain(color);
    }
  });

  it("places all 26 requirements exactly once into valid schedule groups", () => {
    const { data, schedule } = initializeSample();
    const grouped = schedule.groups.flatMap(group => group.rows.map(row => row.id));
    expect(grouped).toHaveLength(26);
    expect(new Set(grouped).size).toBe(26);
    expect([...grouped].sort((a, b) => a - b))
      .toEqual(data.requirements.map(row => row.id).sort((a, b) => a - b));
    expect(schedule.groups.map(group => group.stage)).toEqual(stages);
    expect(schedule.groups.every(group => group.rows.length > 0)).toBe(true);
  });

  it("shows every requirement in the Gantt all-stage view and each stage filter", async () => {
    const { data, local, schedule } = initializeSample();
    // Only presentation fields are consumed; no live queries or mutations run.
    const model = { ...schedule, local } as Model;
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const onSelect = vi.fn();
    try {
      await act(async () => root.render(<RequirementGantt model={model} onSelect={onSelect} />));
      const filter = host.querySelector<HTMLSelectElement>('select[aria-label="甘特图阶段"]')!;
      for (const stage of ["全部", ...stages]) {
        await act(async () => {
          filter.value = stage;
          filter.dispatchEvent(new Event("change", { bubbles: true }));
        });
        const expected = stage === "全部"
          ? data.requirements
          : schedule.groups.find(group => group.stage === stage)!.rows;
        const labels = Array.from(host.querySelectorAll<HTMLButtonElement>("button.p17-gantt-name"));
        expect(labels.map(label => label.textContent)).toEqual(expected.map(row => row.title));
        expect(host.querySelectorAll(".p17-gantt-row:not(.p30-gantt-stage-row)")).toHaveLength(expected.length);
        await act(async () => labels[0]!.click());
        expect(onSelect).toHaveBeenLastCalledWith(expected[0]!.id);
      }
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});

it("does not turn legacy invalid task dates into calendar or Gantt ranges", () => {
  const { schedule } = initializeSample();
  const task = schedule.tasks[0];
  for (const dates of [
    { plannedStartDate: "2026-02-30", plannedEndDate: "2026-03-02" },
    { plannedStartDate: "2026-02-28", plannedEndDate: null },
    { plannedStartDate: null, plannedEndDate: "2026-02-28" },
    { plannedStartDate: "2026-03-02", plannedEndDate: "2026-03-01" },
  ]) expect(taskRange({ ...task, ...dates })).toBeNull();
  expect(dayValue("2026-02-30")).toBeNull();
  expect(taskRange({ ...task, plannedStartDate: "2028-02-29", plannedEndDate: "2028-02-29" }))
    .toEqual({ start: dayValue("2028-02-29"), end: dayValue("2028-02-29") });
});
