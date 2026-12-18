import type { RouterOutputs } from "@/providers/trpc";

export function inventoryLabels(
  row: RouterOutputs["projectExport"]["inventory"]
) {
  return {
    details: {
      overview:
        row.fields +
        " 项概览 · " +
        row.keyItems +
        " 条关键事项 · " +
        row.stack +
        " 项技术栈 · " +
        row.architecture +
        " 张架构图",
      plan: row.phases + " 个阶段 · " + row.linkedRequirements + " 条需求",
      requirements: row.requirements + " 条需求 · " + row.tasks + " 项任务",
      risks: row.risks + " 条风险 · " + row.riskImages + " 张风险图",
      library: row.sources + " 份当前关联资料",
      repositories: row.repositories + " 个仓库",
    },
    materials: row.materials,
    architecture: row.architecture,
    riskImages: row.riskImages,
  };
}
