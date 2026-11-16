import { describe, expect, it } from "vitest";
import { scanEstimateRisks } from "./estimateRisks";
import type { EstimateInput } from "./estimate";

const base: EstimateInput = {
  scenario: "llm_deploy",
  env: "public_cloud",
  hw: "nvidia",
  integrations: 0,
  includeData: false,
  includeHa: false,
  includeTraining: false,
  targetWeeks: 4,
  calibratedBoost: 1,
};

describe("estimateRisks — 需求风险扫描", () => {
  it("理想输入（公有云+GPU+余量充足）无高危风险", () => {
    const risks = scanEstimateRisks({ ...base, includeData: true, includeHa: true, includeTraining: true }, 10, 20);
    expect(risks.filter(risk => risk.level === "high")).toHaveLength(0);
  });

  it("物理离线机房产出高危风险", () => {
    const risks = scanEstimateRisks({ ...base, env: "offline" }, 10, 20);
    expect(risks.some(risk => risk.level === "high" && risk.text.includes("离线"))).toBe(true);
  });

  it("NPU 适配产出高危风险", () => {
    const risks = scanEstimateRisks({ ...base, hw: "npu" }, 10, 20);
    expect(risks.some(risk => risk.level === "high" && risk.text.includes("NPU"))).toBe(true);
  });

  it("排期超期产出高危风险并给出超期百分比", () => {
    const risks = scanEstimateRisks(base, 30, 20);
    const schedule = risks.find(risk => risk.text.includes("排期紧张"));
    expect(schedule).toBeDefined();
    expect(schedule!.level).toBe("high");
    expect(schedule!.text).toContain("50%");
  });

  it("排期余量 <15% 产出预警", () => {
    const risks = scanEstimateRisks(base, 18, 20);
    expect(risks.some(risk => risk.text.includes("余量不足"))).toBe(true);
  });

  it("未勾高可用/数据清洗分别产出提示", () => {
    const risks = scanEstimateRisks(base, 10, 20);
    expect(risks.some(risk => risk.text.includes("高可用压测"))).toBe(true);
    expect(risks.some(risk => risk.text.includes("数据清洗"))).toBe(true);
  });

  it("多个对接系统产出联调风险", () => {
    const risks = scanEstimateRisks({ ...base, integrations: 3 }, 10, 20);
    expect(risks.some(risk => risk.text.includes("对接系统较多"))).toBe(true);
  });
});
