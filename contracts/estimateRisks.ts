/**
 * 需求风险扫描（PRD 模块三-1：AI 需求解析返回 risks: string[]，标出交付边界盲区）。
 * 纯规则引擎，确定性；输入为估期参数，输出风险点列表。
 */
import type { EstimateInput } from "./estimate";

export type RiskItem = {
  level: "high" | "medium" | "low";
  text: string;
};

/**
 * 按估期输入扫描交付盲区与报价风险点：
 * - 物理离线机房：依赖包审批、断网排障、进场审批风险
 * - 国产异构 NPU：算子精度对齐与框架适配风险
 * - 多机多卡分布式：网络与拓扑调优风险
 * - 排期紧张：期望工期 < 修正后工期 → 并行损耗被低估
 * - 未勾高可用压测：验收标准未含等保/容灾 → 后期追加风险
 * - 未勾数据清洗微调：客户数据质量未知 → 工期低估风险
 * - 大量对接系统：接口联调工作量线性放大
 */
export function scanEstimateRisks(input: EstimateInput, spanDays: number, availableDays: number): RiskItem[] {
  const risks: RiskItem[] = [];

  if (input.env === "offline") {
    risks.push({ level: "high", text: "物理机房离线断网：依赖包审批、镜像离线传输与现场排障将显著增加工期，建议在合同中约定进场窗口与离线依赖清单。" });
  }
  if (input.hw === "npu") {
    risks.push({ level: "high", text: "国产异构 NPU 适配：算子精度对齐与框架兼容存在不确定性，建议预留 ≥15% 验证缓冲并明确精度验收口径。" });
  }
  if (input.hw === "distributed") {
    risks.push({ level: "medium", text: "多机多卡分布式推理：网络拓扑与通信调优复杂度高，建议确认机房带宽与卡间互联方案。" });
  }
  if (spanDays > availableDays) {
    const overrun = Math.ceil(((spanDays - availableDays) / availableDays) * 100);
    risks.push({ level: "high", text: `排期紧张：按当前并行人力预计 ${spanDays} 工作日，超出客户期望工期约 ${overrun}%，建议协商延期、追加人力或裁剪首期范围。` });
  } else if (spanDays > availableDays * 0.85) {
    risks.push({ level: "medium", text: `排期余量不足：预计 ${spanDays} 工作日已占用期望工期 ${availableDays} 天的 85% 以上，任一风险兑现即延期，建议设置里程碑缓冲。` });
  }
  if (input.integrations >= 3) {
    risks.push({ level: "medium", text: `对接系统较多（${input.integrations} 个）：接口联调工作量随系统数线性放大，且依赖对方排期，建议明确接口责任人清单与联调窗口。` });
  }
  if (!input.includeHa) {
    risks.push({ level: "medium", text: "未包含高可用压测与安全加固：验收标准未含等保/容灾，客户后续大概率追加，建议报价时显式列为可选项避免范围蔓延。" });
  }
  if (!input.includeData) {
    risks.push({ level: "low", text: "未包含数据清洗与微调：客户数据质量未知，若现场数据脏乱将直接拉长核心开发周期，建议在合同中加入数据前置准备条款。" });
  }
  if (!input.includeTraining && input.targetWeeks <= 4) {
    risks.push({ level: "low", text: "未包含运维交接培训：交付后客户自助运维能力不足，可能转化为驻场支持需求，建议至少提供文档交接。" });
  }
  return risks;
}
