import { z } from "zod";

export const PENDING_VISIT_MATERIALS = "visit_materials_pending";
export const MAX_VISIT_MATERIAL_LENGTH = 5 * 1024 * 1024;

export const saveVisitMaterialsInput = z.object({
  submissionId: z.string().uuid(),
  customerGroupId: z.number().int().positive().optional(),
  newCustomerName: z.string().trim().min(1).max(200).optional(),
  visitAt: z.number().int().min(-8_640_000_000_000).optional(),
  visitNumber: z.number().int().positive().optional(),
  visitPurpose: z.string().trim().max(500).optional(),
  participants: z.string().trim().max(500).optional(),
  content: z.string().max(MAX_VISIT_MATERIAL_LENGTH).refine(text => text.trim().length > 0, "请填写拜访原文"),
  fileName: z.string().min(1).max(255).optional(),
}).refine(input => Boolean(input.customerGroupId) !== Boolean(input.newCustomerName), "请选择客户或填写新客户名称");

export type SaveVisitMaterialsInput = z.infer<typeof saveVisitMaterialsInput>;
