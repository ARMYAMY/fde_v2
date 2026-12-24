import { z } from "zod";
import { isBusinessDate } from "../domain/project/planDates";
import { REQUIREMENT_STAGES } from "./requirementStage";
import { getProjectInput } from "./projectMcp";

export const listProjectPlanInput = getProjectInput.extend({
  stage: z.enum(REQUIREMENT_STAGES).optional().describe("按需求所属业务阶段筛选，省略时包含全部七阶段"),
});

const businessDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isBusinessDate);

export const projectPlanWindowInput = listProjectPlanInput.extend({
  startDate: businessDate.optional().describe("查询起日 YYYY-MM-DD，含当天，省略不限起日"),
  endDate: businessDate.optional().describe("查询止日 YYYY-MM-DD，含当天，省略不限止日"),
}).refine(({ startDate, endDate }) => !startDate || !endDate || startDate <= endDate);

export type ProjectPlanQuery = z.output<typeof projectPlanWindowInput>;
