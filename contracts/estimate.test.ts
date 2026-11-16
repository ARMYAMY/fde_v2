import { describe, expect, it } from "vitest";
import { computeQuote, defaultPriceBookRules } from "./quote";
import {
  calibrate,
  estimate,
  ganttBar,
  toProjectPhases,
  SCENARIO_BASE_DAYS,
  ENV_FACTOR,
  HW_FACTOR,
  DAYS_PER_INTEGRATION,
  DATA_DAYS,
  HA_DAYS,
  TRAINING_DAYS,
} from "./estimate";

describe("estimate — 基线场景", () => {
  it("公有云 + NVIDIA + 无附加 = 场景基准人天，单人串行", () => {
    const result = estimate({
      scenario: "llm_deploy",
      env: "public_cloud",
      hw: "nvidia",
      integrations: 0,
      includeData: false,
      includeHa: false,
      includeTraining: false,
      targetWeeks: 4,
      calibratedBoost: 1.0,
    });
    // E_base = 18 × 1.0 × 1.0 × 1.0 = 18
    expect(result.baseDays).toBeCloseTo(SCENARIO_BASE_DAYS.llm_deploy, 1);
    expect(result.availableDays).toBe(20);
    // 单人串行：H0 = ceil(18/20) = 1，α = 1，E_total = 18
    expect(result.initialHeadcount).toBe(1);
    expect(result.alpha).toBe(1);
    expect(result.totalDays).toBeCloseTo(18, 1);
    expect(result.headcount).toBe(1);
  });

  it("环境与算力系数放大基准人天", () => {
    const result = estimate({
      scenario: "llm_deploy",
      env: "offline",
      hw: "distributed",
      integrations: 0,
      includeData: false,
      includeHa: false,
      includeTraining: false,
      targetWeeks: 4,
      calibratedBoost: 1.0,
    });
    const expected = 18 * ENV_FACTOR.offline * HW_FACTOR.distributed; // 18 × 1.45 × 1.5
    expect(result.baseDays).toBeCloseTo(expected, 0);
  });

  it("对接系统按每系统 +1.5 人天累加", () => {
    const none = estimate({ scenario: "rag_agent", env: "public_cloud", hw: "nvidia", integrations: 0, includeData: false, includeHa: false, includeTraining: false, targetWeeks: 4, calibratedBoost: 1 });
    const three = estimate({ scenario: "rag_agent", env: "public_cloud", hw: "nvidia", integrations: 3, includeData: false, includeHa: false, includeTraining: false, targetWeeks: 4, calibratedBoost: 1 });
    expect(three.baseDays - none.baseDays).toBeCloseTo(3 * DAYS_PER_INTEGRATION, 1);
  });

  it("数据 / HA / 培训 勾选项分别累加 6 / 4 / 2 人天", () => {
    const base = { scenario: "cv_edge" as const, env: "public_cloud" as const, hw: "nvidia" as const, integrations: 0, targetWeeks: 4, calibratedBoost: 1 };
    const withData = estimate({ ...base, includeData: true, includeHa: false, includeTraining: false });
    const withHa = estimate({ ...base, includeData: false, includeHa: true, includeTraining: false });
    const withTraining = estimate({ ...base, includeData: false, includeHa: false, includeTraining: true });
    const none = estimate({ ...base, includeData: false, includeHa: false, includeTraining: false });
    expect(withData.baseDays - none.baseDays).toBeCloseTo(DATA_DAYS, 1);
    expect(withHa.baseDays - none.baseDays).toBeCloseTo(HA_DAYS, 1);
    expect(withTraining.baseDays - none.baseDays).toBeCloseTo(TRAINING_DAYS, 1);
  });
});

describe("estimate — Brooks 定律并行反推", () => {
  it("工期紧张时反推出 >1 人并施加 α 损耗", () => {
    // fullstack 32 人天，2 周内上线 = 10 工作日 → H0 = ceil(32/10) = 4
    const result = estimate({ scenario: "fullstack", env: "public_cloud", hw: "nvidia", integrations: 0, includeData: false, includeHa: false, includeTraining: false, targetWeeks: 2, calibratedBoost: 1 });
    expect(result.availableDays).toBe(10);
    expect(result.initialHeadcount).toBe(4);
    // α = 1 + 0.08 × (4-1) = 1.24
    expect(result.alpha).toBeCloseTo(1.24, 2);
    // E_total = 32 × 1.24 = 39.68
    expect(result.totalDays).toBeCloseTo(32 * 1.24, 1);
    // H = ceil(39.68 / 10) = 4
    expect(result.headcount).toBe(4);
  });

  it("校准系数放大总工时", () => {
    const normal = estimate({ scenario: "llm_deploy", env: "public_cloud", hw: "nvidia", integrations: 0, includeData: false, includeHa: false, includeTraining: false, targetWeeks: 4, calibratedBoost: 1 });
    const boosted = estimate({ scenario: "llm_deploy", env: "public_cloud", hw: "nvidia", integrations: 0, includeData: false, includeHa: false, includeTraining: false, targetWeeks: 4, calibratedBoost: 1.3 });
    expect(boosted.baseDays).toBeCloseTo(normal.baseDays * 1.3, 1);
  });
});

describe("estimate — WBS 与甘特", () => {
  it("阶段起始日累加、总跨度 = 各阶段工作日之和", () => {
    const result = estimate({ scenario: "llm_deploy", env: "offline", hw: "distributed", integrations: 2, includeData: true, includeHa: true, includeTraining: true, targetWeeks: 6, calibratedBoost: 1 });
    expect(result.stages.length).toBeGreaterThan(0);
    expect(result.stages[0].startDay).toBe(0);
    for (let i = 1; i < result.stages.length; i += 1) {
      expect(result.stages[i].startDay).toBe(result.stages[i - 1].startDay + result.stages[i - 1].stageDays);
    }
    expect(result.spanDays).toBe(result.stages.reduce((sum, stage) => sum + stage.stageDays, 0));
  });

  it("ganttBar 返回 0-100 的百分比偏移与宽度", () => {
    const result = estimate({ scenario: "llm_deploy", env: "public_cloud", hw: "nvidia", integrations: 0, includeData: false, includeHa: false, includeTraining: false, targetWeeks: 4, calibratedBoost: 1 });
    const first = result.stages[0];
    const bar = ganttBar(first, result.spanDays);
    expect(bar.left).toBe(0);
    expect(bar.width).toBeGreaterThan(0);
    expect(bar.width).toBeLessThanOrEqual(100);
  });

  it("toProjectPhases 产出可被计价引擎消费的阶段结构", () => {
    const result = estimate({ scenario: "rag_agent", env: "public_cloud", hw: "nvidia", integrations: 1, includeData: true, includeHa: false, includeTraining: false, targetWeeks: 4, calibratedBoost: 1 });
    const phases = toProjectPhases(result);
    expect(phases.length).toBe(result.stages.length);
    phases.forEach(phase => {
      expect(phase.lines.length).toBe(1);
      expect(phase.lines[0].roleKey.length).toBeGreaterThan(0);
      expect(phase.lines[0].days).toBeGreaterThanOrEqual(0.5);
    });
  });
});

describe("toProjectPhases — 当前价目表角色映射", () => {
  const result = estimate({ scenario: "rag_agent", env: "offline", hw: "npu", integrations: 3, includeData: true, includeHa: true, includeTraining: true, targetWeeks: 4, calibratedBoost: 1 });
  const originalRoles = ["architect", "algo_eng", "algo_eng", "mid_fde", "senior_fde", "algo_eng", "mid_fde"];
  const roleKeys = (phases: ReturnType<typeof toProjectPhases>) => phases.map(phase => phase.lines[0].roleKey);

  it("未提供角色列表时保持历史输出", () => {
    expect(roleKeys(toProjectPhases(result))).toEqual(originalRoles);
    expect(toProjectPhases(result, undefined)).toEqual(toProjectPhases(result));
  });

  it("将算法与交付角色准确映射为已配置的 developer / fde", () => {
    const available = ["project_manager", "qa", "developer", "fde", "architect"];
    const phases = toProjectPhases(result, available);
    expect(roleKeys(phases)).toEqual(["architect", "developer", "developer", "fde", "fde", "developer", "fde"]);
    expect(phases.map(phase => phase.lines[0].days)).toEqual(result.stages.map(stage => Math.max(0.5, stage.days)));
    expect(result.stages.map(stage => stage.roleKey)).toEqual(originalRoles);
  });

  it("优先保留已配置的原角色，再考虑别名", () => {
    const available = ["fde", "developer", "architect", "algo_eng", "mid_fde", "senior_fde"];
    expect(roleKeys(toProjectPhases(result, available))).toEqual(originalRoles);
  });

  it("别名不存在时使用首个已配置角色，不产出虚构的 key", () => {
    const available = ["custom_consultant", "developer"];
    const phases = toProjectPhases(result, available);
    expect(roleKeys(phases)).toEqual(["custom_consultant", "developer", "developer", "custom_consultant", "custom_consultant", "developer", "custom_consultant"]);
    expect(roleKeys(phases).every(key => available.includes(key))).toBe(true);
    expect(roleKeys(toProjectPhases(result, ["only_configured_role"]))).toEqual(Array(7).fill("only_configured_role"));
  });

  it("显式空列表拒绝生成，不能回退到未配置角色", () => {
    expect(() => toProjectPhases(result, [])).toThrow("当前价目表尚未配置人力角色");
  });

  it("映射为默认 CPQ 角色后可直接计价，不触发 UNKNOWN_LABOR_ROLE", () => {
    const rules = defaultPriceBookRules();
    const phases = toProjectPhases(result, rules.laborRoles.map(role => role.key));
    expect(roleKeys(phases)).toEqual(["solution_architect", "developer", "developer", "fde_engineer", "fde_engineer", "developer", "fde_engineer"]);
    const quote = computeQuote({ mode: "project", phases, expenses: [], taxMode: "inclusive", manualDiscountPercent: 0 }, rules, 1);
    expect(quote.totals.totalCents).toBeGreaterThan(0);
    expect(quote.lines.filter(line => line.category === "labor")).toHaveLength(phases.length);
  });
});

describe("calibrate — 结项复盘自进化", () => {
  it("无样本保持当前系数 1.0", () => {
    const result = calibrate([]);
    expect(result.boost).toBe(1);
    expect(result.samples).toBe(0);
  });

  it("历史超支（实际 > 报价）上调系数：需 ≥3 个已确认独立样本且基线一致", () => {
    const result = calibrate([
      { quoted: 20, actual: 30, uncalibratedDays: 20, appliedBoost: 1, sourceKey: "q:1", confirmed: true },
      { quoted: 24, actual: 30, uncalibratedDays: 24, appliedBoost: 1, sourceKey: "q:2", confirmed: true },
      { quoted: 40, actual: 60, uncalibratedDays: 40, appliedBoost: 1, sourceKey: "q:3", confirmed: true },
    ]);
    // 比值 = 1.5 / 1.25 / 1.5，均值 1.417，中位数 1.5
    expect(result.samples).toBe(3);
    expect(result.avgDeviation).toBeCloseTo((1.5 + 1.25 + 1.5) / 3, 2);
    expect(result.boost).toBeCloseTo(1.5, 2);
    expect(result.overestimate).toBe(false);
    expect(result.ready).toBe(true);
  });

  it("未确认或基线不一致的样本不参与校准，样本不足保持当前系数", () => {
    const unconfirmed = calibrate([
      { quoted: 20, actual: 30, uncalibratedDays: 20, appliedBoost: 1, sourceKey: "q:1" },
    ]);
    expect(unconfirmed.samples).toBe(0);
    expect(unconfirmed.ready).toBe(false);
    expect(unconfirmed.boost).toBe(1);

    const inconsistent = calibrate([
      { quoted: 20, actual: 30, uncalibratedDays: 15, appliedBoost: 1, sourceKey: "q:1", confirmed: true },
    ]);
    expect(inconsistent.samples).toBe(0);

    const tooFew = calibrate([
      { quoted: 20, actual: 30, uncalibratedDays: 20, appliedBoost: 1, sourceKey: "q:1", confirmed: true },
      { quoted: 24, actual: 30, uncalibratedDays: 24, appliedBoost: 1, sourceKey: "q:2", confirmed: true },
    ]);
    expect(tooFew.ready).toBe(false);
    expect(tooFew.boost).toBe(1);
  });

  it("历史高估（实际 < 报价）下调系数", () => {
    const result = calibrate([
      { quoted: 30, actual: 24, uncalibratedDays: 30, appliedBoost: 1, sourceKey: "q:1", confirmed: true },
      { quoted: 30, actual: 21, uncalibratedDays: 30, appliedBoost: 1, sourceKey: "q:2", confirmed: true },
      { quoted: 30, actual: 27, uncalibratedDays: 30, appliedBoost: 1, sourceKey: "q:3", confirmed: true },
    ]);
    expect(result.boost).toBeLessThan(1);
    expect(result.overestimate).toBe(true);
    expect(result.ready).toBe(true);
  });

  it("极端样本收敛到 [0.8, 2.0]", () => {
    const high = calibrate([
      { quoted: 10, actual: 100, uncalibratedDays: 10, appliedBoost: 1, sourceKey: "q:1", confirmed: true },
      { quoted: 10, actual: 100, uncalibratedDays: 10, appliedBoost: 1, sourceKey: "q:2", confirmed: true },
      { quoted: 10, actual: 100, uncalibratedDays: 10, appliedBoost: 1, sourceKey: "q:3", confirmed: true },
    ]);
    const low = calibrate([
      { quoted: 100, actual: 1, uncalibratedDays: 100, appliedBoost: 1, sourceKey: "q:1", confirmed: true },
      { quoted: 100, actual: 1, uncalibratedDays: 100, appliedBoost: 1, sourceKey: "q:2", confirmed: true },
      { quoted: 100, actual: 1, uncalibratedDays: 100, appliedBoost: 1, sourceKey: "q:3", confirmed: true },
    ]);
    expect(high.boost).toBeLessThanOrEqual(2.0);
    expect(low.boost).toBeGreaterThanOrEqual(0.8);
  });

  it("已校准报价准确后系数不回退，同数据幂等", () => {
    const sample = (sourceKey: string, appliedBoost: number) => ({ sourceKey, quoted: 20 * appliedBoost, actual: 30, uncalibratedDays: 20, appliedBoost, confirmed: true });
    const before = [sample("one", 1), sample("two", 1), sample("three", 1)];
    const first = calibrate(before);
    expect(first.boost).toBe(1.5);
    const accurate = [sample("four", 1.5), sample("five", 1.5), sample("six", 1.5)];
    const second = calibrate([...before, ...accurate], first.boost);
    expect(second.boost).toBe(1.5);
    expect(calibrate([...before, ...accurate], second.boost)).toEqual(second);
  });

  it("重复项目不增加独立样本，冲突重复不按输入顺序挑选", () => {
    const sample = (sourceKey: string) => ({ sourceKey, quoted: 20, actual: 30, uncalibratedDays: 20, appliedBoost: 1, confirmed: true });
    const repeated = Array.from({ length: 20 }, () => sample("one"));
    expect(calibrate(repeated)).toMatchObject({ samples: 1, ready: false });
    const others = [sample("two"), sample("three")];
    expect(calibrate([...repeated, ...others])).toMatchObject({ samples: 3, ready: true, boost: 1.5 });
    expect(calibrate([...repeated, { ...sample("one"), actual: 40 }, ...others])).toMatchObject({ samples: 2, ready: false });
  });

  it("一个极端样本不能压倒两个独立正常项目", () => {
    const sample = (sourceKey: string, actual: number) => ({ sourceKey, quoted: 20, actual, uncalibratedDays: 20, appliedBoost: 1, confirmed: true });
    expect(calibrate([sample("one", 24), sample("two", 24), sample("extreme", 400000)])).toMatchObject({ boost: 1.2, samples: 3, outlierSamples: 1, ready: true });
    expect(calibrate([{ quoted: 20, actual: 40 }])).toMatchObject({ samples: 0, ready: false });
  });
});

describe("阶段人天守恒", () => {
  it("20 总人天不能被分阶段舍入成 20.1", () => {
    const result = estimate({ scenario: "llm_deploy", env: "public_cloud", hw: "nvidia", integrations: 0, includeData: false, includeHa: false, includeTraining: true, targetWeeks: 4, calibratedBoost: 1 });
    expect(result.totalDays).toBe(20);
    expect(result.stages.reduce((sum, stage) => sum + Math.round(stage.days * 10), 0)).toBe(200);
    expect(toProjectPhases(result).reduce((sum, phase) => sum + Math.round(phase.lines[0].days * 10), 0)).toBe(200);
  });

  it("不同场景、附加阶段、并行损耗及校准下都按0.1人天守恒", () => {
    for (const scenario of Object.keys(SCENARIO_BASE_DAYS) as Array<keyof typeof SCENARIO_BASE_DAYS>) {
      for (const env of Object.keys(ENV_FACTOR) as Array<keyof typeof ENV_FACTOR>) {
        for (const hw of Object.keys(HW_FACTOR) as Array<keyof typeof HW_FACTOR>) {
          for (const flags of [0, 1, 2, 3, 4, 5, 6, 7]) {
            for (const calibratedBoost of [0.8, 1, 2]) {
              const result = estimate({ scenario, env, hw, integrations: flags % 2 ? 3 : 0, includeData: Boolean(flags & 1), includeHa: Boolean(flags & 2), includeTraining: Boolean(flags & 4), targetWeeks: flags % 2 ? 1 : 4, calibratedBoost });
              expect(result.stages.reduce((sum, stage) => sum + Math.round(stage.days * 10), 0)).toBe(Math.round(result.totalDays * 10));
              expect(result.stages.every(stage => Math.abs(stage.days * 10 - Math.round(stage.days * 10)) < 0.000001)).toBe(true);
            }
          }
        }
      }
    }
  });
});
