import { REQUIREMENT_STAGES } from "../../contracts/requirementStage";
import {
  exportModules,
  type ProjectExportSelection,
} from "../../contracts/projectExport";

export function exportPhases(requirements: { id: number; stage: string }[]) {
  const groups = REQUIREMENT_STAGES.map(stage => ({
    stage,
    requirementIds: requirements.filter(r => r.stage === stage).map(r => r.id),
  }));
  if (
    groups.reduce((n, g) => n + g.requirementIds.length, 0) !==
    requirements.length
  )
    throw Error("需求阶段无效");
  return groups;
}

export function originalTotals(
  sources: { storageKey: string | null; fileSize: number | null }[],
  canReadRaw: boolean
) {
  let materials = 0,
    bytes = 0;
  if (canReadRaw)
    for (const { storageKey, fileSize } of sources) {
      if (!storageKey) continue;
      if (
        fileSize === null ||
        fileSize < 0 ||
        !Number.isSafeInteger(fileSize) ||
        !Number.isSafeInteger(bytes + fileSize)
      )
        throw Error("原文件大小未知，请核对资料");
      materials++;
      bytes += fileSize;
    }
  return { materials, bytes };
}

export function exportPreviewRows(
  { selected, format, history, images }: ProjectExportSelection,
  inventory: { architecture: number; riskImages: number; materials: number }
) {
  const rows: { label: string; count?: number }[] = [];
  if ((selected.length || history) && format === "zip")
    rows.push({ label: "项目汇总.md" });
  for (const [key, title, path] of exportModules)
    if (selected.includes(key))
      rows.push({ label: format === "zip" ? path : title });
  if (history)
    rows.push({ label: format === "zip" ? "07_AI整理历史.md" : "AI整理历史" });
  if (format === "zip") {
    if (selected.includes("library") && inventory.materials)
      rows.push({ label: "资料/", count: inventory.materials });
    if (images && selected.includes("overview") && inventory.architecture)
      rows.push({ label: "架构图片/", count: inventory.architecture });
    if (images && selected.includes("risks") && inventory.riskImages)
      rows.push({ label: "风险图片/", count: inventory.riskImages });
  }
  return rows;
}
