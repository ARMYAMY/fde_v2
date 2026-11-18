import { useId, useMemo, useState } from "react";
import { useQuoteAiTask } from "@/hooks/useQuoteAiTask";
import { useQuoteInputDraft } from "@/hooks/useQuoteInputDraft";
import { QuoteAiTaskStatus } from "./QuoteAiTaskStatus";
import { estimate, ganttBar, toProjectPhases, type EstimateEnv, type EstimateHw, type EstimateScenario } from "@contracts/estimate";
import { ESTIMATE_REQUIREMENT_MAX_LENGTH } from "@contracts/estimateRequirement";
import { scanEstimateRisks } from "@contracts/estimateRisks";
import { cn } from "@/lib/utils";

type PhaseDraft = {
  key: string;
  name: string;
  description?: string;
  lines: Array<{ roleKey: string; days: number; note?: string }>;
};

type Props = {
  /** 应用到项目阶段（复用既有阶段表单与计价引擎） */
  onApplyPhases: (phases: PhaseDraft[]) => void;
  /** 自进化校准系数（结项复盘回填，默认 1.0） */
  calibratedBoost?: number;
  /** 当前价目表的人力角色；空列表时禁止生成无法计价的阶段。 */
  availableRoles?: Array<{ key: string; name: string }>;
  disabled?: boolean;
};

const SCENARIOS: Array<{ value: EstimateScenario; label: string }> = [
  { value: "llm_deploy", label: "大模型私有化推理部署（基准 18 人天）" },
  { value: "rag_agent", label: "企业级 RAG / Agent 开发（基准 24 人天）" },
  { value: "cv_edge", label: "CV / 多模态边缘集成（基准 16 人天）" },
  { value: "fullstack", label: "全栈业务系统对接（基准 32 人天）" },
];

const ENVS: Array<{ value: EstimateEnv; label: string }> = [
  { value: "public_cloud", label: "公有云标准环境 (1.0x)" },
  { value: "private_cloud", label: "客户专有云 VPC (1.2x)" },
  { value: "offline", label: "物理机房离线断网 (1.45x)" },
];

const HWS: Array<{ value: EstimateHw; label: string }> = [
  { value: "nvidia", label: "标准 NVIDIA GPU (1.0x)" },
  { value: "npu", label: "国产异构 NPU 适配 (1.35x)" },
  { value: "distributed", label: "多机多卡分布式推理 (1.5x)" },
];

const REQUIREMENT_EXAMPLES = [
  {
    key: "bank",
    label: "银行离线 NPU 部署",
    text: "某国有银行客户需要在物理机房完全离线断网环境下部署 Qwen3-32B 大模型，硬件为国产昇腾 910B NPU 算力卡。需要对接行内 3 个现有业务审批系统，并包含数据清洗微调以及等保高可用压测。客户要求 4 周内必须上线，上线后需要给行方运维团队做 2 天实战培训。",
  },
  {
    key: "rag",
    label: "专有云 RAG + 微调",
    text: "互联网金融客户希望在专有云 VPC 上构建企业级 RAG 知识库问答与 Agent 助手，使用标准 NVIDIA GPU。需要对接 2 个内部文档与工单系统，包含历史知识库清洗与评测集构建，期望 5 周交付，含 2 天使用培训。",
  },
  {
    key: "cv",
    label: "园区边缘 CV 质检",
    text: "智能制造园区需要边缘端 CV 视觉质检模型推理集成，适配国产 NPU 盒子，现场专有云环境。需对接 1 个 MES 告警系统，不涉及模型微调但需要高可用稳定性压测，期望 3 周上线。",
  },
];

export function EstimatorPanel({ onApplyPhases, calibratedBoost = 1.0, availableRoles, disabled = false }: Props) {
  const requirementId = useId();
  const [requirement, setRequirement] = useQuoteInputDraft("legacy-requirement", "");
  const [scenario, setScenario] = useQuoteInputDraft<EstimateScenario>("legacy-scenario", "llm_deploy");
  const [env, setEnv] = useQuoteInputDraft<EstimateEnv>("legacy-env", "public_cloud");
  const [hw, setHw] = useQuoteInputDraft<EstimateHw>("legacy-hw", "nvidia");
  const [integrations, setIntegrations] = useQuoteInputDraft("legacy-integrations", 2);
  const [targetWeeks, setTargetWeeks] = useQuoteInputDraft("legacy-targetWeeks", 4);
  const [includeData, setIncludeData] = useQuoteInputDraft("legacy-includeData", true);
  const [includeHa, setIncludeHa] = useQuoteInputDraft("legacy-includeHa", false);
  const [includeTraining, setIncludeTraining] = useQuoteInputDraft("legacy-includeTraining", true);
  const parseRequirement = useQuoteAiTask("parseRequirement", {
    accept: input => input.requirement === requirement,
    onSuccess: (parsed, _input, restored) => {
      if (restored) return;
      setScenario(parsed.scenario);
      setEnv(parsed.env);
      setHw(parsed.hw);
      setIntegrations(parsed.integrations);
      setTargetWeeks(parsed.targetWeeks);
      setIncludeData(parsed.includeData);
      setIncludeHa(parsed.includeHa);
      setIncludeTraining(parsed.includeTraining);
    },
  });
  const busy = disabled || parseRequirement.isPending;
  const missingRoles = availableRoles?.length === 0;
  const parsed = parseRequirement.data;
  const parametersChanged = parsed != null && (
    parsed.scenario !== scenario || parsed.env !== env || parsed.hw !== hw ||
    parsed.integrations !== integrations || parsed.targetWeeks !== targetWeeks ||
    parsed.includeData !== includeData || parsed.includeHa !== includeHa || parsed.includeTraining !== includeTraining
  );

  const result = useMemo(
    () =>
      estimate({
        scenario,
        env,
        hw,
        integrations,
        includeData,
        includeHa,
        includeTraining,
        targetWeeks,
        calibratedBoost,
      }),
    [scenario, env, hw, integrations, includeData, includeHa, includeTraining, targetWeeks, calibratedBoost]
  );

  const ruleRisks = useMemo(
    () => scanEstimateRisks(
      { scenario, env, hw, integrations, includeData, includeHa, includeTraining, targetWeeks, calibratedBoost },
      result.spanDays,
      result.availableDays
    ),
    [scenario, env, hw, integrations, includeData, includeHa, includeTraining, targetWeeks, calibratedBoost, result.spanDays, result.availableDays]
  );

  const [expanded, setExpanded] = useState(false);

  return (
    <details className="rounded-lg border border-zinc-200" open={expanded} onToggle={event => setExpanded((event.target as HTMLDetailsElement).open)}>
      <summary className="cursor-pointer list-none px-3 py-2.5 text-sm text-zinc-600">
        估算工期和人手（可一键生成报价内容）
        <span className="ml-2 text-[11px] text-zinc-500">
          选好项目情况，自动算出需要几天、几个人，还能生成甘特排期
        </span>
      </summary>
      <div className="space-y-4 border-t border-zinc-100 p-3">
        <div className="space-y-3 rounded-lg border border-red-100 bg-red-50/30 p-3" aria-busy={parseRequirement.isPending}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <label htmlFor={requirementId} className="text-sm font-semibold text-zinc-900">AI 需求解析</label>
              <p id={`${requirementId}-hint`} className="mt-1 text-xs leading-5 text-zinc-500">粘贴客户需求、会议纪要或标书片段，解析场景、部署条件与交付范围。未明确的参数会列为待确认估期假设。</p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-zinc-500">示例</span>
              {REQUIREMENT_EXAMPLES.map(example => (
                <button
                  key={example.key}
                  type="button"
                  disabled={busy}
                  className="rounded-md border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 hover:border-red-200 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-50"
                  onClick={() => {
                    setRequirement(example.text);
                    parseRequirement.reset();
                  }}
                >
                  {example.label}
                </button>
              ))}
            </div>
          </div>
          <textarea
            id={requirementId}
            value={requirement}
            maxLength={ESTIMATE_REQUIREMENT_MAX_LENGTH}
            disabled={busy}
            aria-describedby={`${requirementId}-hint`}
            placeholder="例如：银行需要在离线机房部署大模型，使用国产 NPU，对接 3 个业务系统，含数据清洗与高可用压测，4 周上线并培训运维团队。"
            className="min-h-28 w-full resize-y rounded-md border border-zinc-200 bg-white p-2.5 text-sm text-zinc-900 placeholder:text-zinc-500 focus:border-red-300 focus:outline-none focus:ring-2 focus:ring-red-100 disabled:opacity-60"
            onChange={event => {
              setRequirement(event.target.value);
            }}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] tabular-nums text-zinc-500">{requirement.length} / {ESTIMATE_REQUIREMENT_MAX_LENGTH} 字</p>
            <button
              type="button"
              disabled={busy || !requirement.trim()}
              onClick={() => parseRequirement.mutate({ requirement })}
              className="rounded-md bg-red-600 px-3 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {parseRequirement.isPending ? "正在解析需求…" : "AI 解析并填充估期"}
            </button>
          </div>
          <QuoteAiTaskStatus task={parseRequirement} />
          {parsed && parametersChanged && <button type="button" disabled={busy} className="text-xs text-red-600 underline" onClick={() => { setScenario(parsed.scenario); setEnv(parsed.env); setHw(parsed.hw); setIntegrations(parsed.integrations); setTargetWeeks(parsed.targetWeeks); setIncludeData(parsed.includeData); setIncludeHa(parsed.includeHa); setIncludeTraining(parsed.includeTraining); }}>应用上次 AI 解析的参数</button>}
          {parseRequirement.error && <p role="alert" className="text-xs leading-5 text-red-600">需求解析失败：{parseRequirement.error.message}</p>}
          {parsed && <p role="status" className="text-xs leading-5 text-zinc-600">{parametersChanged ? "估期参数已手动调整，下方保留上次需求解析的风险与待确认项。" : "已填充全部估期参数，请核对下方风险与待确认项后生成阶段。"}</p>}
        </div>

        <fieldset disabled={busy} className="grid min-w-0 gap-3 disabled:opacity-60 sm:grid-cols-2 lg:grid-cols-3">
          <label className="block text-xs font-medium text-zinc-600">
            项目场景基准
            <select value={scenario} onChange={event => setScenario(event.target.value as EstimateScenario)} className="mt-1 h-9 w-full rounded-md border bg-white px-2 text-sm">
              {SCENARIOS.map(option => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-medium text-zinc-600">
            部署环境复杂度
            <select value={env} onChange={event => setEnv(event.target.value as EstimateEnv)} className="mt-1 h-9 w-full rounded-md border bg-white px-2 text-sm">
              {ENVS.map(option => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-medium text-zinc-600">
            算力与框架适配
            <select value={hw} onChange={event => setHw(event.target.value as EstimateHw)} className="mt-1 h-9 w-full rounded-md border bg-white px-2 text-sm">
              {HWS.map(option => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-medium text-zinc-600">
            对接业务系统数量
            <input type="number" min={0} max={50} value={integrations} onChange={event => setIntegrations(Math.min(50, Math.max(0, Math.trunc(Number(event.target.value) || 0))))} className="mt-1 h-9 w-full rounded-md border px-2 text-sm tabular-nums" />
            <span className="mt-0.5 block text-[11px] text-zinc-500">每系统约 +1.5 人天</span>
          </label>
          <label className="block text-xs font-medium text-zinc-600">
            期望上线工期（周）
            <input type="number" min={1} max={52} step={0.5} value={targetWeeks} onChange={event => setTargetWeeks(Math.min(52, Math.max(1, Number(event.target.value) || 1)))} className="mt-1 h-9 w-full rounded-md border px-2 text-sm tabular-nums" />
            <span className="mt-0.5 block text-[11px] text-zinc-500">每周按 5 个工作日</span>
          </label>
          <div className="space-y-1 text-xs text-zinc-700 sm:col-span-2 lg:col-span-1">
            <label className="flex items-center gap-2"><input type="checkbox" checked={includeData} onChange={event => setIncludeData(event.target.checked)} className="h-4 w-4 rounded border-zinc-300" />数据清洗/微调（+6 人天）</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={includeHa} onChange={event => setIncludeHa(event.target.checked)} className="h-4 w-4 rounded border-zinc-300" />高可用压测/加固（+4 人天）</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={includeTraining} onChange={event => setIncludeTraining(event.target.checked)} className="h-4 w-4 rounded border-zinc-300" />运维交接培训（+2 人天）</label>
          </div>
        </fieldset>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Metric label="预估总工作量" value={`${result.baseDays} 人天`} hint="含复杂度系数" />
          <Metric label="含并行损耗" value={`${result.totalDays} 人天`} hint="多人协作的实际投入" />
          <Metric label="建议投入人力" value={`${result.headcount} 人`} hint={`初步 ${result.initialHeadcount} 人`} accent />
          <Metric label="预计实际工期" value={`${result.spanWeeks} 周`} hint={result.onSchedule ? "排期可控" : "超出期望工期"} accent={!result.onSchedule} />
        </div>

        {parsed && (
          <div className="rounded-lg border border-red-100 bg-red-50/30 p-3">
            <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-zinc-800">
              <span className="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-bold text-white">AI</span>
              需求解析 · 风险与待确认项
            </p>
            <p className="mb-2 text-[11px] leading-5 text-zinc-500">来自模型对需求原文的分析；未明确字段的默认估期假设也在此列出，请逐项确认。</p>
            {parsed.risks.length > 0 ? (
              <ul className="list-disc space-y-1 pl-4 text-xs leading-5 text-zinc-700">
                {parsed.risks.map((risk, index) => <li key={index}>{risk}</li>)}
              </ul>
            ) : <p className="text-xs leading-5 text-zinc-500">模型未列出具体风险，请仍核对交付边界与验收口径。</p>}
          </div>
        )}

        {ruleRisks.length > 0 && (
          <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3">
            <p className="mb-1.5 text-xs font-semibold text-zinc-800">规则扫描 · 当前估期参数</p>
            <p className="mb-2 text-[11px] leading-5 text-zinc-500">按环境、算力、附加范围与排期的固定规则检查，随参数调整自动更新。</p>
            <ul className="space-y-1">
              {ruleRisks.map((risk, index) => (
                <li key={index} className="flex items-start gap-2 text-xs leading-5 text-zinc-700">
                  <span
                    className={cn(
                      "mt-0.5 shrink-0 rounded px-1 py-0.5 text-[10px] font-medium",
                      risk.level === "high" ? "bg-red-100 text-red-700" : risk.level === "medium" ? "bg-zinc-200 text-zinc-700" : "bg-zinc-100 text-zinc-500"
                    )}
                  >
                    {risk.level === "high" ? "高" : risk.level === "medium" ? "中" : "低"}
                  </span>
                  {risk.text}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="overflow-x-auto rounded-lg border border-zinc-200">
          <table className="w-full min-w-[520px] text-sm">
            <thead className="bg-zinc-50 text-left text-xs text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">交付阶段</th>
                <th className="px-3 py-2 text-right font-medium">预估人天</th>
                <th className="px-3 py-2 text-right font-medium">并行人数</th>
                <th className="px-3 py-2 text-right font-medium">阶段工期</th>
                <th className="w-40 px-3 py-2 font-medium">排期甘特进度</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {result.stages.map(stage => {
                const bar = ganttBar(stage, result.spanDays);
                return (
                  <tr key={stage.key}>
                    <td className="px-3 py-2 text-zinc-800">{stage.name}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-zinc-600">{stage.days}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-zinc-600">{stage.parallel}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-zinc-600">D{stage.startDay + 1}-D{stage.startDay + stage.stageDays}</td>
                    <td className="px-3 py-2">
                      <div className="relative h-2 w-full rounded-full bg-zinc-100">
                        <div className="absolute h-2 rounded-full bg-red-600" style={{ left: `${bar.left}%`, width: `${Math.max(4, bar.width)}%` }} aria-hidden="true" />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {missingRoles && <p id={`${requirementId}-roles`} role="alert" className="text-xs leading-5 text-red-600">当前价目表尚未配置人力角色与单价，请先配置并启用后再生成项目阶段。</p>}
        <button
          type="button"
          disabled={busy || missingRoles}
          aria-describedby={missingRoles ? `${requirementId}-roles` : undefined}
          onClick={() => onApplyPhases(toProjectPhases(result, availableRoles?.map(role => role.key)))}
          className="rounded-md bg-red-600 px-3 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
        >
          用估期结果生成项目阶段
        </button>
        <p className="text-[11px] text-zinc-500">生成后会覆盖下方阶段与人力，可在阶段表单中继续微调；金额仍由价目表确定性计算。</p>
      </div>
    </details>
  );
}

function Metric({ label, value, hint, accent }: { label: string; value: string; hint: string; accent?: boolean }) {
  return (
    <div className="rounded-lg border border-zinc-200 bg-white p-3">
      <p className="text-xs text-zinc-500">{label}</p>
      <p className={cn("mt-1 text-lg font-semibold tabular-nums", accent ? "text-red-600" : "text-zinc-900")}>{value}</p>
      <p className="mt-0.5 text-[11px] text-zinc-500">{hint}</p>
    </div>
  );
}
