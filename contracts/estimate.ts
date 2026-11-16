/**
 * 需求估期与人力反推引擎（Estimator）。
 *
 * 依据 PRD §4 模块一：
 * - 场景基准人天 × 环境/算力复杂度系数 × 自进化校准系数 = 单人串行总工时 E_base
 * - Brooks 定律修正并行人力：H0=ceil(E_base/D_avail)，α=1+0.08·max(0,H0-1)，
 *   E_total=E_base·α，建议投入 H=ceil(E_total/D_avail)
 * - WBS 阶段甘特：stageDays=ceil(阶段人天/并行人数)，累加得 startDay 与总跨度
 *
 * 纯函数、无副作用、不调用模型；输出可直接映射为 ProjectQuoteConfig.phases，
 * 交给既有确定性计价引擎出价。
 */
import { z } from "zod";

/** 交付场景基准（单人串行人天）。 */
export const EstimateScenarioSchema = z.enum([
  "llm_deploy",
  "rag_agent",
  "cv_edge",
  "fullstack",
]);
export type EstimateScenario = z.infer<typeof EstimateScenarioSchema>;

/** 部署环境复杂度系数。 */
export const EstimateEnvSchema = z.enum(["public_cloud", "private_cloud", "offline"]);
export type EstimateEnv = z.infer<typeof EstimateEnvSchema>;

/** 算力与框架适配系数。 */
export const EstimateHwSchema = z.enum(["nvidia", "npu", "distributed"]);
export type EstimateHw = z.infer<typeof EstimateHwSchema>;

export const SCENARIO_BASE_DAYS: Record<EstimateScenario, number> = {
  llm_deploy: 18,
  rag_agent: 24,
  cv_edge: 16,
  fullstack: 32,
};

export const SCENARIO_LABEL: Record<EstimateScenario, string> = {
  llm_deploy: "大模型私有化推理部署与调优",
  rag_agent: "企业级 RAG / Agent 定制开发",
  cv_edge: "CV / 多模态边缘端推理集成",
  fullstack: "全栈业务系统定制与算力对接",
};

export const ENV_FACTOR: Record<EstimateEnv, number> = {
  public_cloud: 1.0,
  private_cloud: 1.2,
  offline: 1.45,
};

export const HW_FACTOR: Record<EstimateHw, number> = {
  nvidia: 1.0,
  npu: 1.35,
  distributed: 1.5,
};

/** 每个额外对接系统的增量人天。 */
export const DAYS_PER_INTEGRATION = 1.5;
/** 数据清洗/微调增量人天。 */
export const DATA_DAYS = 6;
/** 高可用压测与安全加固增量人天。 */
export const HA_DAYS = 4;
/** 运维交接培训增量授课天。 */
export const TRAINING_DAYS = 2;
/** Brooks 并行协同损耗系数（每多 1 人 α 增 8%）。 */
export const BROOKS_ALPHA = 0.08;

export const EstimateInputSchema = z.object({
  scenario: EstimateScenarioSchema,
  env: EstimateEnvSchema,
  hw: EstimateHwSchema,
  /** 对接业务系统 / API 数量 */
  integrations: z.number().int().min(0).max(50).default(0),
  /** 数据清洗 / 评测集 / 微调 */
  includeData: z.boolean().default(false),
  /** 高可用容灾压测与安全加固 */
  includeHa: z.boolean().default(false),
  /** 上线后运维交接培训 */
  includeTraining: z.boolean().default(false),
  /** 客户期望上线工期（周），用于反推并行人力 */
  targetWeeks: z.number().min(1).max(52).default(4),
  /** 自进化校准系数（结项复盘回填，默认 1.0） */
  calibratedBoost: z.number().min(0.5).max(3).default(1.0),
});
export type EstimateInput = z.infer<typeof EstimateInputSchema>;

/** 单个 WBS 阶段（含甘特排期）。 */
export type EstimateStage = {
  key: string;
  name: string;
  /** 阶段总人天（已含并行损耗分摊） */
  days: number;
  /** 阶段折算工作日（并行后） */
  stageDays: number;
  /** 甘特起始工作日（0 基，D1 = 0） */
  startDay: number;
  /** 阶段建议并行人数 */
  parallel: number;
  /** 建议角色 key（映射到价目表人力角色） */
  roleKey: string;
  note?: string;
};

export type EstimateResult = {
  /** 单人串行总工时（人天），已含复杂度系数与校准 */
  baseDays: number;
  /** Brooks 修正后总人天 */
  totalDays: number;
  /** 并行协同损耗系数 α */
  alpha: number;
  /** 初步人数 H0 */
  initialHeadcount: number;
  /** 建议投入人数 H */
  headcount: number;
  /** 可用工作日 D_avail = 5 × targetWeeks */
  availableDays: number;
  /** 实际预计工期（工作日） */
  spanDays: number;
  /** 预计工期（周，向上取整到 0.5） */
  spanWeeks: number;
  /** 是否可在客户期望工期内完成 */
  onSchedule: boolean;
  stages: EstimateStage[];
};

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** 按角色权重把总人天拆分到各 WBS 阶段；返回阶段人天（未并行折算）。 */
function stageWeights(input: EstimateInput): Array<{ key: string; name: string; weight: number; roleKey: string; note?: string }> {
  const stages: Array<{ key: string; name: string; weight: number; roleKey: string; note?: string }> = [
    { key: "discovery", name: "需求调研与架构设计", weight: 0.15, roleKey: "architect", note: "现场调研、方案设计与技术选型" },
    { key: "build", name: "核心开发与集成", weight: 0.4, roleKey: "algo_eng", note: "模型/系统核心开发与接口对接" },
    { key: "integration", name: "联调与优化", weight: 0.25, roleKey: "algo_eng", note: "系统集成联调、性能与精度调优" },
    { key: "acceptance", name: "交付验收与压测", weight: 0.2, roleKey: "mid_fde", note: "验收测试、压测与文档交付" },
  ];
  if (input.includeHa) {
    stages.push({ key: "ha", name: "高可用压测与安全加固", weight: 0.1, roleKey: "senior_fde", note: "容灾压测、等保与安全加固" });
  }
  if (input.includeData) {
    stages.push({ key: "data", name: "数据清洗与模型微调", weight: 0.12, roleKey: "algo_eng", note: "评测集构建与微调对齐" });
  }
  if (input.includeTraining) {
    stages.push({ key: "training", name: "运维交接培训", weight: 0.05, roleKey: "mid_fde", note: "客户运维团队交接与授课" });
  }
  return stages;
}

/** 角色增量映射：把场景附加范围折算成额外人天，归入对应阶段。 */
function integrationAddDays(input: EstimateInput): number {
  return input.integrations * DAYS_PER_INTEGRATION;
}

/**
 * 执行估期计算。
 * E_base = (场景基准 + 附加范围) × envFactor × hwFactor × calibratedBoost
 */
export function estimate(input: EstimateInput): EstimateResult {
  const scenarioBase = SCENARIO_BASE_DAYS[input.scenario];
  const envF = ENV_FACTOR[input.env];
  const hwF = HW_FACTOR[input.hw];
  const boost = input.calibratedBoost;

  let addDays = integrationAddDays(input);
  if (input.includeData) addDays += DATA_DAYS;
  if (input.includeHa) addDays += HA_DAYS;
  if (input.includeTraining) addDays += TRAINING_DAYS;

  // E_base：场景基准按系数放大，附加范围（对接/数据/HA/培训）为绝对增量不重复放大
  const baseDays = round1((scenarioBase * envF * hwF * boost) + addDays);

  const availableDays = Math.max(1, Math.round(input.targetWeeks * 5));
  const initialHeadcount = Math.max(1, Math.ceil(baseDays / availableDays));
  const alpha = 1 + BROOKS_ALPHA * Math.max(0, initialHeadcount - 1);
  const totalDays = round1(baseDays * alpha);
  const headcount = Math.max(1, Math.ceil(totalDays / availableDays));
  const alphaRounded = Math.round(alpha * 100) / 100;

  const weights = stageWeights(input);
  const totalWeight = weights.reduce((sum, stage) => sum + stage.weight, 0);
  // 在 0.1 人天的整数单位上按最大余数法分配，避免逐阶段四舍五入凭空增减工时。
  const totalUnits = Math.round(totalDays * 10);
  const allocations = weights.map((stage, index) => {
    const exact = totalUnits * stage.weight / totalWeight;
    return { index, units: Math.floor(exact), remainder: exact - Math.floor(exact) };
  });
  const remaining = totalUnits - allocations.reduce((sum, stage) => sum + stage.units, 0);
  const priority = [...allocations].sort((left, right) => right.remainder - left.remainder || left.index - right.index);
  for (let index = 0; index < remaining; index += 1) priority[index].units += 1;

  let cursor = 0;
  const stages: EstimateStage[] = weights.map((stage, index) => {
    const stageDaysTotal = allocations[index].units / 10;
    const parallel = Math.max(1, Math.min(headcount, Math.ceil(stageDaysTotal / Math.max(1, availableDays / weights.length))));
    const stageDays = Math.max(1, Math.ceil(stageDaysTotal / parallel));
    const result: EstimateStage = {
      key: stage.key,
      name: stage.name,
      days: round1(stageDaysTotal),
      stageDays,
      startDay: cursor,
      parallel,
      roleKey: stage.roleKey,
      note: stage.note,
    };
    cursor += stageDays;
    return result;
  });

  const spanDays = cursor;
  const spanWeeks = Math.ceil(spanDays / 5 * 2) / 2;
  return {
    baseDays,
    totalDays,
    alpha: alphaRounded,
    initialHeadcount,
    headcount,
    availableDays,
    spanDays,
    spanWeeks,
    onSchedule: spanDays <= availableDays,
    stages,
  };
}

/**
 * 把估期结果映射为既有 ProjectQuoteConfig.phases，
 * 复用确定性计价引擎出价（每阶段 1 条人力行，人天 = 阶段总人天）。
 * 提供角色列表时只使用已配置的 key；未提供时保留历史角色输出。
 */
export function toProjectPhases(result: EstimateResult, availableRoleKeys?: readonly string[]): Array<{
  key: string;
  name: string;
  description?: string;
  lines: Array<{ roleKey: string; days: number; note?: string }>;
}> {
  if (availableRoleKeys?.length === 0) {
    throw new Error("当前价目表尚未配置人力角色，无法生成项目阶段");
  }
  const aliases: Record<string, string[]> = {
    algo_eng: ["developer"],
    mid_fde: ["fde", "fde_engineer"],
    senior_fde: ["fde", "fde_engineer"],
    architect: ["solution_architect"],
  };
  const resolveRole = (roleKey: string): string => availableRoleKeys === undefined
    ? roleKey
    : [roleKey, ...(aliases[roleKey] ?? [])].find(key => availableRoleKeys.includes(key)) ?? availableRoleKeys[0];

  return result.stages.map(stage => ({
    key: stage.key,
    name: stage.name,
    description: stage.note,
    lines: [{ roleKey: resolveRole(stage.roleKey), days: Math.max(0.5, stage.days), note: `并行 ${stage.parallel} 人 · 阶段 ${stage.stageDays} 工作日` }],
  }));
}

/** 甘特条渲染辅助：返回百分比偏移与宽度。 */
export function ganttBar(stage: EstimateStage, spanDays: number): { left: number; width: number } {
  const span = Math.max(1, spanDays);
  return {
    left: (stage.startDay / span) * 100,
    width: (stage.stageDays / span) * 100,
  };
}

/** 结项复盘样本：报价人天 vs 实际消耗人天。 */
export const RetroSampleSchema = z.object({
  id: z.string().min(1).max(80),
  project: z.string().trim().min(1).max(200),
  quoted: z.number().min(0.5).max(10_000),
  actual: z.number().min(0.5).max(10_000),
  note: z.string().trim().max(500).optional(),
});
export type RetroSample = z.infer<typeof RetroSampleSchema>;

/** 每个 sourceKey 是一个独立交付项目，不能用不同修订或重试充当新项目。 */
export type RetroRatioSample = {
  quoted: number;
  actual: number;
  uncalibratedDays?: number | null;
  appliedBoost?: number | null;
  sourceKey?: string;
  confirmed?: boolean;
};

export const MIN_CALIBRATION_PROJECTS = 3;
export const CALIBRATION_ALGORITHM_VERSION = "independent-baseline-median-v2";

export const CalibrationResultSchema = z.object({
  boost: z.number().min(0.8).max(2.0),
  /** 已确认、基线可验证的独立项目数。 */
  samples: z.number().int().min(0),
  /** 实际 / 未校准基线的均值，仅用于解释，不直接作为系数。 */
  avgDeviation: z.number().finite(),
  overestimate: z.boolean(),
  ready: z.boolean(),
  excludedSamples: z.number().int().min(0),
  outlierSamples: z.number().int().min(0),
  /** 截断后的比率四分位间距，反映样本分歧，不是模型自报概率。 */
  spread: z.number().min(0),
});
export type CalibrationResult = z.infer<typeof CalibrationResultSchema>;

/**
 * 使用每份报价当时保存的未校准基线，避免“已校准报价准确后系数退回 1”。
 * 未知旧基线、未确认样本和同项目重复记录均不能学习。至少三个独立项目，
 * 先对单样本比率截断，再取中位数；一个极端样本不会压倒正常项目。
 */
export function calibrate(samples: RetroRatioSample[], currentBoost = 1.0): CalibrationResult {
  const previous = Number.isFinite(currentBoost) ? Math.min(2, Math.max(0.8, currentBoost)) : 1;
  const grouped = new Map<string, RetroRatioSample[]>();
  for (const sample of samples) {
    if (sample.sourceKey) grouped.set(sample.sourceKey, [...(grouped.get(sample.sourceKey) ?? []), sample]);
  }
  const ratios: number[] = [];
  for (const entries of grouped.values()) {
    const sample = entries[0];
    // 同一独立来源若出现相互冲突的数据，不凭输入顺序挑选一个用于学习。
    if (entries.some(entry => entry.quoted !== sample.quoted || entry.actual !== sample.actual || entry.uncalibratedDays !== sample.uncalibratedDays || entry.appliedBoost !== sample.appliedBoost || entry.confirmed !== sample.confirmed)) continue;
    const baseline = sample.uncalibratedDays;
    const boost = sample.appliedBoost;
    if (sample.confirmed !== true || typeof baseline !== "number" || typeof boost !== "number" ||
      ![sample.quoted, sample.actual, baseline, boost].every(value => Number.isFinite(value) && value > 0) ||
      Math.abs(sample.quoted - baseline * boost) > Math.max(0.1, sample.quoted * 0.001)) continue;
    ratios.push(sample.actual / baseline);
  }
  const bounded = ratios.map(ratio => Math.min(2, Math.max(0.8, ratio))).sort((left, right) => left - right);
  const quantile = (fraction: number) => {
    if (!bounded.length) return 1;
    const index = (bounded.length - 1) * fraction;
    const lower = Math.floor(index);
    return bounded[lower] + (bounded[Math.ceil(index)] - bounded[lower]) * (index - lower);
  };
  const avgDeviation = ratios.length ? ratios.reduce((sum, ratio) => sum + ratio, 0) / ratios.length : 1;
  const ready = ratios.length >= MIN_CALIBRATION_PROJECTS;
  return {
    boost: ready ? Math.round(quantile(0.5) * 100) / 100 : previous,
    samples: ratios.length,
    avgDeviation: Math.round(avgDeviation * 1000) / 1000,
    overestimate: avgDeviation < 1,
    ready,
    excludedSamples: samples.length - ratios.length,
    outlierSamples: ratios.filter(ratio => ratio < 0.8 || ratio > 2).length,
    spread: Math.round((quantile(0.75) - quantile(0.25)) * 1000) / 1000,
  };
}
