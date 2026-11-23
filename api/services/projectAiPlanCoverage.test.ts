import { describe, expect, it } from "vitest";
import {
  validatePlanCoverage,
  type PlanCoverageCandidate,
} from "./projectMemoryAi";

const evidenceText = `项目一期实施计划
1. 需求调研与确认
  1.1 访谈业务部门
  1.2 整理字段清单
  1.3 确认验收口径
2. 数据准备
  2.1 收集历史单据
  2.2 清洗字段
  2.3 建立测试数据
  2.4 数据校验
3. 系统配置
  3.1 配置业务规则
  3.2 配置权限
  3.3 配置审计
4. 联调与测试
  4.1 接口联调
  4.2 场景测试
  4.3 性能测试
  4.4 回归测试
5. 上线与验收
  5.1 上线演练
  5.2 客户培训
  5.3 正式上线
  5.4 验收归档`;

const subtaskCounts = [3, 4, 3, 4, 4];

function completeCandidates() {
  const candidates: PlanCoverageCandidate[] = Array.from(
    { length: 5 },
    (_, index) => ({
      type: "plan_phase",
      candidateKey: `phase-${index + 1}`,
      phaseCandidateKey: null,
    })
  );
  let task = 0;
  for (const [index, count] of subtaskCounts.entries())
    for (let item = 0; item < count; item += 1) {
      task += 1;
      candidates.push({
        type: "action_item",
        candidateKey: `task-${task}`,
        phaseCandidateKey: `phase-${index + 1}`,
      });
    }
  return candidates;
}

describe("项目计划候选覆盖校验", () => {
  it("把五个一级阶段和十八条子任务识别为完整覆盖", () => {
    const result = validatePlanCoverage(completeCandidates(), evidenceText);
    expect(result.coverage).toBe("complete");
    expect(result.phaseCount).toBe(5);
    expect(result.taskCount).toBe(18);
    expect(result.evidencePhaseCount).toBe(5);
    expect(result.tasksWithoutPhase).toBe(0);
    expect(result.tasksWithUnknownPhaseKey).toBe(0);
    expect(result.warnings).toEqual([]);
  });

  it("按 Issue 形态给出缺阶段告警，不把不完整结果伪装成完整", () => {
    const candidates = [
      { type: "plan_phase", candidateKey: "phase-1" },
      { type: "plan_phase", candidateKey: "phase-2" },
      ...Array.from({ length: 8 }, (_, index) => ({
        type: "action_item",
        candidateKey: `task-${index + 1}`,
        phaseCandidateKey: null,
      })),
      {
        type: "action_item",
        candidateKey: "task-9",
        phaseCandidateKey: "phase-missing",
      },
    ];
    const result = validatePlanCoverage(candidates);
    expect(result.coverage).toBe("incomplete");
    expect(result.phaseCount).toBe(2);
    expect(result.taskCount).toBe(9);
    expect(result.tasksWithoutPhase).toBe(8);
    expect(result.tasksWithUnknownPhaseKey).toBe(1);
    expect(result.warnings).toHaveLength(3);
    expect(result.warnings).toContain("8 条任务未关联阶段");
    expect(result.warnings).toContain("1 条任务指向不存在的阶段候选");
    expect(result.warnings).toContain("阶段候选仅 2 条");
  });

  it("原文有五个一级阶段而候选只给两条时按原文补告警", () => {
    const result = validatePlanCoverage(
      [
        { type: "plan_phase", candidateKey: "phase-1" },
        { type: "plan_phase", candidateKey: "phase-2" },
      ],
      evidenceText
    );
    expect(result.evidencePhaseCount).toBe(5);
    expect(result.warnings).toEqual([
      "阶段候选仅 2 条，原文列出 5 个一级阶段",
    ]);
  });

  it("把人工已选阶段视为已关联，不误报缺阶段", () => {
    const result = validatePlanCoverage([
      { type: "plan_phase", candidateKey: "phase-1" },
      { type: "action_item", candidateKey: "task-1", phaseId: 41 },
    ]);
    expect(result.coverage).toBe("complete");
    expect(result.tasksWithoutPhase).toBe(0);
  });
});
