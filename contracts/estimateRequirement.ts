import { z } from "zod";
import { EstimateInputSchema } from "./estimate";

export const ESTIMATE_REQUIREMENT_MAX_LENGTH = 8000;

export const QuoteRequirementInputSchema = z
  .object({
    requirement: z.string().trim()
      .min(1, "请先填写客户需求")
      .max(ESTIMATE_REQUIREMENT_MAX_LENGTH, "客户需求不能超过 8000 字"),
  })
  .strict();
export type QuoteRequirementInput = z.infer<typeof QuoteRequirementInputSchema>;

const fields = EstimateInputSchema.shape;

/** 只返回估期参数与风险；校准系数和价格继续由既有确定性流程管理。 */
export const EstimateRequirementResultSchema = z
  .object({
    scenario: fields.scenario,
    env: fields.env,
    hw: fields.hw,
    integrations: fields.integrations.unwrap(),
    targetWeeks: fields.targetWeeks.unwrap(),
    includeData: fields.includeData.unwrap(),
    includeHa: fields.includeHa.unwrap(),
    includeTraining: fields.includeTraining.unwrap(),
    risks: z.array(z.string().trim().min(1).max(500)).max(30),
  })
  .strict();
export type EstimateRequirementResult = z.infer<typeof EstimateRequirementResultSchema>;
