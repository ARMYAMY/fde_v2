import { libraryStages, libraryExtensions } from "../../contracts/libraryUpload";
export const libraryStage = (value: string | null | undefined) => libraryStages.includes(value ?? "") ? value! : "其他";
export function libraryDisplayName(title: string, original?: string | null) {
  const ext = original?.match(/\.[a-z0-9]+$/i)?.[0] ?? "";
  return ext && !title.toLowerCase().endsWith(ext.toLowerCase()) ? title + ext : title;
}
export const libraryNameKey = (title: string, original?: string | null) => libraryDisplayName(title.trim(), original).toLowerCase();
export function normalizeLibraryName(value: string, original?: string | null) {
  const title = value.trim();
  const containsControl = Array.from(title).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
  if (!title || containsControl || /[<>:"/\\|?*]/.test(title) || title.endsWith(".")) throw Error("请填写有效的资料名称");
  const actual = original?.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
  const supplied = title.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
  if (actual && supplied && libraryExtensions.some(ext => ext === supplied) && actual !== supplied)
    throw Error("不能通过重命名改变原文件格式");
  const normalized = libraryDisplayName(title, original);
  if (normalized.length > 200) throw Error("资料名称不能超过200字");
  return normalized;
}
export function libraryCounts(rows: readonly { materialStage: string | null }[]) {
  const stages: Record<string, number> = Object.fromEntries(libraryStages.map(stage => [stage, 0]));
  for (const row of rows) stages[libraryStage(row.materialStage)]++;
  return { total: rows.length, stages };
}
