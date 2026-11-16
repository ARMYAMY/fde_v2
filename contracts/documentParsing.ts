export const INVALID_PDF_CODE = "INVALID_PDF_STRUCTURE";
export const spreadsheetMessages = {
  SPREADSHEET_MISSING: "未找到 Excel 原附件，请重新上传。",
  SPREADSHEET_DENIED: "工作台无权读取 Excel 附件，请联系管理员检查文件权限。",
  SPREADSHEET_READ_FAILED: "Excel 附件读取失败，请稍后重试。",
  SPREADSHEET_INVALID: "无法解析 Excel 内容，请确认工作簿能正常打开，并保存为有效的 .xlsx 或 .xls。",
  SPREADSHEET_CELL_LIMIT: "Excel 超过 5 万个单元格（含空白格式单元格），请拆分工作表后上传。",
  SPREADSHEET_RANGE_LIMIT: "Excel 工作表范围合计超过 100 万格，请删除多余空白行列或拆分文件后上传。",
};
export function spreadsheetFailure(value: unknown) {
  const code = value instanceof Error ? value.message : value;
  if (typeof code !== "string" || !Object.hasOwn(spreadsheetMessages, code)) return null;
  return { code, message: spreadsheetMessages[code as keyof typeof spreadsheetMessages] };
}
export function displayParseError(message: string | null) {
  if (message?.startsWith("Cannot access file ") && /\.xlsx?$/i.test(message))
    return "上次整理未能读取 Excel 附件，可用原资料重新解析。";
  return message;
}
export const INVALID_PDF_MESSAGE =
  "PDF文件结构无效或不完整，原文件已保留。请重新导出有效PDF后上传，或改用Word文件、粘贴正文；对同一文件重新解析不能修复内容。";

/** Recognize both the stable code and the historical PDF.js error on read. */
export function isInvalidPdfStructure(value: unknown): boolean {
  const message = value instanceof Error ? value.message : value;
  return typeof message === "string" &&
    (message === INVALID_PDF_CODE || /^Invalid PDF structure\.?$/i.test(message.trim()));
}
